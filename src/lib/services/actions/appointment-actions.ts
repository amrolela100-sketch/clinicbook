import 'server-only';
import { randomUUID } from 'node:crypto';
import { medicalSchema, paymentSchema, reviewSchema, transitionSchema } from '../../action-schemas';
import { isValidCalendarDate } from '../../domain/locale';
import { canAccess } from '../../auth/guards';
import { SupabaseActionError, throwTranslatedError, type ActionHandler } from './types';

export const handleTransition: ActionHandler = async ({ payload }) => {
  const b = transitionSchema.parse(payload);

  const { transitionSupabaseAppointment } = await import('../supabase-booking-service');
  const result = await transitionSupabaseAppointment(b.id, b.status, b.reason);
  if (!result.success) {
    throw new SupabaseActionError(
      result.error || 'تعذر تغيير حالة الموعد.',
      result.code === 'FORBIDDEN'
        ? 403
        : result.code === 'UNAUTHORIZED'
          ? 401
          : result.code === 'NOT_FOUND'
            ? 404
            : 422,
      result.code || 'ACTION_ERROR',
    );
  }
  return { success: true, data: result.data };
};

export const handlePayment: ActionHandler = async ({ user, serverClient, payload }) => {
  const b = paymentSchema.parse(payload);
  if (!['doctor', 'receptionist', 'clinic_owner'].includes(user.role)) {
    throw new SupabaseActionError('غير مصرح لك بتنفيذ هذا الإجراء.', 403, 'FORBIDDEN');
  }

  const { data: appt, error: fetchErr } = await serverClient
    .from('appointments')
    .select('id, organization_id, clinic_id, doctor_id, patient_id, status, payment_status')
    .eq('id', b.id)
    .maybeSingle();

  if (fetchErr) {
    throwTranslatedError(fetchErr, 'تعذر جلب بيانات الموعد.');
  }
  if (!appt) {
    throw new SupabaseActionError('الموعد غير موجود.', 404, 'NOT_FOUND');
  }

  const hasAccess = canAccess(
    user,
    {
      organizationId: appt.organization_id,
      doctorId: appt.doctor_id,
      clinicId: appt.clinic_id,
      patientId: appt.patient_id,
    },
    'appointment',
  );
  if (!hasAccess) {
    throw new SupabaseActionError('غير مصرح لك بتنفيذ هذا الإجراء.', 403, 'FORBIDDEN');
  }

  if (!['confirmed', 'checked_in', 'completed'].includes(appt.status)) {
    throw new SupabaseActionError('لا يمكن تحصيل كشفية موعد غير مؤكد.', 422, 'INVALID_STATE');
  }
  if (appt.payment_status !== 'unpaid') {
    throw new SupabaseActionError('الكشفية محصلة مسبقاً.', 422, 'ALREADY_PAID');
  }

  const { data: paidId, error: rpcErr } = await serverClient.rpc('mark_appointment_paid_cash', {
    p_appointment_id: b.id,
  });

  if (rpcErr) {
    if (rpcErr.code === 'PGRST202') {
      throw new SupabaseActionError(
        'ترحيل تسجيل الدفع النقدي الذري غير مطبق على قاعدة البيانات.',
        500,
        'MIGRATION_REQUIRED',
      );
    }
    throwTranslatedError(rpcErr, 'تعذر تسجيل الدفع.');
  }
  if (!paidId) {
    throw new SupabaseActionError('غير مصرح لك بتسجيل الدفع لهذا الموعد.', 403, 'FORBIDDEN');
  }

  return { success: true, data: { id: b.id, payment: 'paid_cash' } };
};

export const handleMedical: ActionHandler = async ({ user, serverClient, payload }) => {
  const b = medicalSchema.parse(payload);

  // A clinic owner may record an encounter only when they are themselves the doctor on it.
  if (user.role !== 'doctor' && user.role !== 'clinic_owner') {
    throw new SupabaseActionError('غير مصرح لك بتسجيل السجل الطبي.', 403, 'FORBIDDEN');
  }

  const { data: appt, error: apptErr } = await serverClient
    .from('appointments')
    .select('id, organization_id, clinic_id, doctor_id, patient_id, status')
    .eq('id', b.appointmentId)
    .maybeSingle();

  if (apptErr) {
    throwTranslatedError(apptErr, 'تعذر جلب بيانات الموعد.');
  }
  if (!appt) {
    throw new SupabaseActionError('الموعد غير موجود.', 404, 'NOT_FOUND');
  }

  if (appt.status === 'cancelled' || appt.status === 'no_show') {
    throw new SupabaseActionError(
      'لا يمكن تسجيل استشارة لموعد ملغي أو متخلف عن الحضور.',
      422,
      'INVALID_STATE',
    );
  }

  if (appt.doctor_id !== user.id) {
    throw new SupabaseActionError('غير مصرح لك بتسجيل السجل الطبي لهذا المريض.', 403, 'FORBIDDEN');
  }

  const followUpDate = b.followUp && isValidCalendarDate(b.followUp) ? b.followUp : null;

  const { error: medErr } = await serverClient.rpc('save_medical_record_and_complete', {
    p_appointment_id: b.appointmentId,
    p_diagnosis: b.diagnosis,
    p_complaint: b.complaint,
    p_notes: b.notes,
    p_prescription: b.medications,
    p_follow_up: followUpDate,
    p_visible: b.visible,
  });

  if (medErr) {
    if (medErr.code === '42501') {
      throw new SupabaseActionError('غير مصرح لك بتسجيل هذه الزيارة.', 403, 'FORBIDDEN');
    }
    if (medErr.code === 'P0002') {
      throw new SupabaseActionError('الموعد غير موجود.', 404, 'NOT_FOUND');
    }
    if (['22023', '22007', '23514', '55000'].includes(medErr.code ?? '')) {
      throw new SupabaseActionError(
        'لا يمكن حفظ الاستشارة وإكمال الزيارة في حالتها الحالية.',
        422,
        'INVALID_STATE',
      );
    }
    if (medErr.code === 'PGRST202') {
      throw new SupabaseActionError(
        'ترحيل حفظ الاستشارة الذري غير مطبق على قاعدة البيانات.',
        500,
        'MIGRATION_REQUIRED',
      );
    }
    console.error('[Atomic Encounter RPC Error]:', { code: medErr.code });
    throw new SupabaseActionError('تعذر حفظ السجل الطبي وإكمال الزيارة.', 500, 'DB_ERROR');
  }

  return { success: true, data: { appointmentId: b.appointmentId } };
};

export const handleReview: ActionHandler = async ({ user, serverClient, payload }) => {
  if (user.role !== 'patient') {
    throw new SupabaseActionError('التقييم متاح للمرضى بعد اكتمال الزيارة فقط.', 403, 'FORBIDDEN');
  }

  const b = reviewSchema.parse(payload);

  const { data: appt, error: apptErr } = await serverClient
    .from('appointments')
    .select('id, organization_id, doctor_id, patient_id, status')
    .eq('id', b.appointmentId)
    .maybeSingle();

  if (apptErr) {
    throwTranslatedError(apptErr, 'تعذر جلب بيانات الموعد.');
  }
  if (!appt) {
    throw new SupabaseActionError('الموعد غير موجود.', 404, 'NOT_FOUND');
  }

  if (appt.patient_id !== user.id) {
    throw new SupabaseActionError('لا يمكنك تقييم موعد مسجل لمريض آخر.', 403, 'FORBIDDEN');
  }

  if (appt.status !== 'completed') {
    throw new SupabaseActionError('التقييم متاح بعد اكتمال الزيارة فقط.', 422, 'INVALID_STATE');
  }

  const { data: existingReview, error: revErr } = await serverClient
    .from('reviews')
    .select('id')
    .eq('appointment_id', b.appointmentId)
    .maybeSingle();

  if (revErr) {
    throwTranslatedError(revErr, 'تعذر التحقق من وجود تقييم سابق.');
  }

  if (existingReview) {
    throw new SupabaseActionError('سبق أن قيّمت هذه الزيارة.', 422, 'ALREADY_REVIEWED');
  }

  const reviewId = randomUUID();
  const { error: insErr } = await serverClient.from('reviews').insert({
    id: reviewId,
    appointment_id: b.appointmentId,
    doctor_id: appt.doctor_id,
    patient_id: user.id,
    rating: b.rating,
    comment: b.comment,
    is_published: true,
  });

  if (insErr) {
    throwTranslatedError(insErr, 'تعذر حفظ التقييم.');
  }

  return { success: true, data: { id: reviewId } };
};
