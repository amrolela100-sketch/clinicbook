import 'server-only';
import { randomUUID } from 'node:crypto';
import { exceptionSchema, scheduleSchema } from '../../action-schemas';
import { SupabaseActionError, throwTranslatedError, type ActionHandler } from './types';

export const handleSchedule: ActionHandler = async ({ user, serverClient, payload }) => {
  const b = scheduleSchema.parse(payload);

  const isDocSelf = user.role === 'doctor' && user.id === b.doctorId;
  let targetOrgId = user.organizationId;

  if (!isDocSelf) {
    const { data: targetDoc, error: targetDocError } = await serverClient
      .from('doctors')
      .select('id, organization_id')
      .eq('id', b.doctorId)
      .maybeSingle();

    if (targetDocError) {
      throwTranslatedError(targetDocError, 'تعذر التحقق من الطبيب.');
    }
    if (!targetDoc) {
      throw new SupabaseActionError('الطبيب غير موجود.', 404, 'NOT_FOUND');
    }
    targetOrgId = targetDoc.organization_id;
  }

  const isOwner = user.role === 'clinic_owner' && user.organizationId === targetOrgId;
  if (!isOwner && !isDocSelf) {
    throw new SupabaseActionError('غير مصرح لك بتعديل جدول الدوام.', 403, 'FORBIDDEN');
  }

  for (const s of b.shifts) {
    if (s.end <= s.start) {
      throw new SupabaseActionError('يجب أن تكون نهاية الدوام بعد بدايته.', 422, 'INVALID_TIME');
    }
    const hasOverlap = b.shifts.some(
      (t) =>
        t !== s && t.day === s.day && s.active && t.active && t.start < s.end && t.end > s.start,
    );
    if (hasOverlap) {
      throw new SupabaseActionError('يوجد تداخل في فترات الدوام.', 422, 'OVERLAP');
    }
  }

  const clinicId = b.clinicId;
  if (!clinicId) {
    throw new SupabaseActionError('العيادة غير محددة لتسجيل الدوام.', 422, 'MISSING_CLINIC');
  }

  const { error: replaceErr } = await serverClient.rpc('replace_availability_atomic', {
    p_doctor_id: b.doctorId,
    p_clinic_id: clinicId,
    p_shifts: b.shifts,
  });

  if (replaceErr) {
    const message = replaceErr.message || '';
    if (replaceErr.code === '42501' || message.includes('FORBIDDEN')) {
      throw new SupabaseActionError('غير مصرح لك بتعديل جدول دوام هذا الطبيب.', 403, 'FORBIDDEN');
    }
    if (replaceErr.code === '22023') {
      if (message.includes('DOCTOR_NOT_IN_CLINIC')) {
        throw new SupabaseActionError(
          'الطبيب غير مسجل في هذا الفرع، ولا يمكن إنشاء دوام له فيه.',
          422,
          'DOCTOR_NOT_IN_CLINIC',
        );
      }
      const overlap = message.includes('OVERLAPPING_SHIFTS');
      throw new SupabaseActionError(
        overlap ? 'يوجد تداخل في فترات الدوام.' : 'بيانات جدول الدوام غير صالحة.',
        422,
        overlap ? 'OVERLAP' : 'INVALID_TIME',
      );
    }
    if (replaceErr.code === 'P0002' || message.includes('DOCTOR_NOT_FOUND')) {
      throw new SupabaseActionError('الطبيب غير موجود.', 404, 'NOT_FOUND');
    }
    if (replaceErr.code === 'PGRST202') {
      throw new SupabaseActionError(
        'ترحيل استبدال جدول الدوام الذري غير مطبق على قاعدة البيانات.',
        500,
        'MIGRATION_REQUIRED',
      );
    }
    console.error('[Atomic Schedule RPC Error]:', { code: replaceErr.code });
    throw new SupabaseActionError('تعذر تحديث جدول الدوام ذرياً.', 500, 'DB_ERROR');
  }

  return { success: true, data: { doctorId: b.doctorId, shifts: b.shifts } };
};

export const handleException: ActionHandler = async ({ user, serverClient, payload }) => {
  const b = exceptionSchema.parse(payload);

  const isDocSelf = user.role === 'doctor' && user.id === b.doctorId;
  let targetOrgId = user.organizationId;

  if (!isDocSelf) {
    const { data: targetDoc, error: targetDocError } = await serverClient
      .from('doctors')
      .select('id, organization_id')
      .eq('id', b.doctorId)
      .maybeSingle();

    if (targetDocError) {
      throwTranslatedError(targetDocError, 'تعذر التحقق من الطبيب.');
    }
    if (!targetDoc) {
      throw new SupabaseActionError('الطبيب غير موجود.', 404, 'NOT_FOUND');
    }
    targetOrgId = targetDoc.organization_id;
  }

  const isOwner = user.role === 'clinic_owner' && user.organizationId === targetOrgId;
  if (!isOwner && !isDocSelf) {
    throw new SupabaseActionError('غير مصرح لك بإضافة إجازة أو فترة استثنائية.', 403, 'FORBIDDEN');
  }

  if (b.end <= b.start) {
    throw new SupabaseActionError('حدد فترة إجازة صالحة.', 422, 'INVALID_RANGE');
  }

  const { data: docExists, error: docErr } = await serverClient
    .from('doctors')
    .select('id')
    .eq('id', b.doctorId)
    .maybeSingle();

  if (docErr) {
    throwTranslatedError(docErr, 'تعذر التحقق من الطبيب.');
  }
  if (!docExists) {
    throw new SupabaseActionError('الطبيب غير موجود.', 404, 'NOT_FOUND');
  }

  const { data: conflicts } = await serverClient
    .from('appointments')
    .select('id')
    .eq('doctor_id', b.doctorId)
    .in('status', ['pending', 'confirmed', 'checked_in'])
    .lt('start_at', b.end)
    .gt('end_at', b.start);

  const affected = conflicts?.length ?? 0;
  const exId = randomUUID();

  const { data: member } = await serverClient
    .from('organization_members')
    .select('clinic_id')
    .eq('user_id', b.doctorId)
    .maybeSingle();
  let clinicId: string | undefined = member?.clinic_id ?? undefined;
  if (!clinicId && isDocSelf) {
    clinicId = user.clinicId;
  }
  const exceptionOrgId = targetOrgId ?? user.organizationId;
  if (!clinicId && exceptionOrgId) {
    const { data: c } = await serverClient
      .from('clinics')
      .select('id')
      .eq('organization_id', exceptionOrgId)
      .limit(1)
      .maybeSingle();
    clinicId = c?.id;
  }
  if (!clinicId) {
    clinicId = user.clinicId;
  }

  const { error: insErr } = await serverClient.from('availability_exceptions').insert({
    id: exId,
    doctor_id: b.doctorId,
    clinic_id: clinicId || null,
    start_at: b.start,
    end_at: b.end,
    reason: b.reason,
    created_by: user.id,
  });

  if (insErr) {
    throwTranslatedError(insErr, 'تعذر تسجيل الإجازة.');
  }

  return { success: true, data: { id: exId, affected } };
};
