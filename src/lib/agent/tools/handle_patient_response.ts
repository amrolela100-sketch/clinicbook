import { z } from 'zod';
import { defineTool } from '../types';
import { currentUser, demoEnabled, isSupabaseConfigured } from '@/lib/auth/session';
import { canAccess } from '@/lib/auth/guards';
import { canTransition } from '@/lib/services/appointment-lifecycle';
import type { Organization } from '@/lib/services/booking-service';

/**
 * Handles attendance confirmation or cancellation strictly under the
 * verified actor's own role and ownership/branch scope.
 */
export default defineTool({
  name: 'handle_patient_response',
  description: 'معالجة رد المريض على رسالة التأكيد: تأكيد الحضور، أو طلب الإلغاء، أو الاعتذار',
  inputSchema: z.object({
    appointmentId: z.string().min(1).describe('معرف الموعد المراد تحديثه'),
    action: z
      .enum(['confirm_attendance', 'cancel_appointment'])
      .describe('الإجراء المطلوب بناءً على رد المريض'),
    reason: z.string().max(500).default('').describe('سبب الإلغاء في حال اعتذار المريض'),
  }),
  async execute({ appointmentId, action, reason }, context) {
    const actor = context?.actor ?? (await currentUser().catch(() => null));
    if (!actor || actor.role === 'super_admin') {
      return {
        success: false,
        code: 'FORBIDDEN',
        message: 'غير مصرح لك بتعديل حالة هذا الموعد.',
      };
    }

    if (!demoEnabled()) {
      if (!isSupabaseConfigured()) {
        return {
          success: false,
          code: 'SUPABASE_NOT_CONFIGURED',
          message: 'قاعدة البيانات السحابية غير مهيأة حالياً.',
        };
      }

      const { transitionSupabaseAppointment } =
        await import('@/lib/services/supabase-booking-service');
      const nextStatus = action === 'confirm_attendance' ? 'confirmed' : 'cancelled';
      const effectiveReason =
        action === 'cancel_appointment' ? reason || 'اعتذار المريض عبر المساعد الذكي' : undefined;

      const res = await transitionSupabaseAppointment(appointmentId, nextStatus, effectiveReason);
      if (!res.success) {
        return {
          success: false,
          code: res.code ?? 'ACTION_ERROR',
          message: res.error ?? 'تعذر تحديث حالة الموعد.',
        };
      }

      return {
        success: true,
        status: nextStatus,
        message:
          nextStatus === 'confirmed'
            ? 'تم تأكيد موعد المريض بنجاح، وتنبيه العيادة.'
            : 'تم إلغاء الموعد وتحرير الفترة الزمنية لتصبح متاحة فوراً لمرضى آخرين.',
      };
    }

    const { appointments, saveAppointment, get, audit } = await import('@/lib/demo-db');
    const appt = appointments().find((a) => a.id === appointmentId);

    if (!appt) {
      return {
        success: false,
        code: 'NOT_FOUND',
        message: 'لم يتم العثور على الموعد المحدد.',
      };
    }

    if (!canAccess(actor, appt, 'appointment')) {
      return {
        success: false,
        code: 'FORBIDDEN',
        message: 'غير مصرح لك بتعديل هذا الموعد لأنه لا يتبع لحسابك.',
      };
    }

    const org = get<Organization>('organization', appt.organizationId);
    const cancelHours = org?.cancelHours ?? 2;
    const now = new Date();
    const isEncounterDoctor = appt.doctorId === actor.id;

    if (action === 'confirm_attendance') {
      if (actor.role === 'patient') {
        return {
          success: false,
          code: 'FORBIDDEN',
          message: 'تأكيد المواعيد المعلقة يتم عبر طاقم العيادة فقط.',
        };
      }
      if (appt.status === 'confirmed') {
        return {
          success: true,
          status: 'confirmed',
          message: 'الموعد مؤكد مسبقاً، تم تثبيت تأكيد حضور المريض في النظام.',
        };
      }

      const check = canTransition(
        appt,
        'confirmed',
        actor.role,
        now,
        cancelHours,
        '',
        isEncounterDoctor,
      );
      if (!check.success) {
        return {
          success: false,
          code: check.code,
          message: check.error,
        };
      }

      saveAppointment({ ...appt, status: 'confirmed' as const });
      audit(actor, 'appointment.confirmed_by_agent', appt.id);

      return {
        success: true,
        status: 'confirmed',
        message: 'تم تأكيد موعد المريض بنجاح، وتنبيه العيادة.',
      };
    }

    if (action === 'cancel_appointment') {
      const effectiveReason = reason || 'اعتذار المريض عبر المساعد الذكي';
      const check = canTransition(
        appt,
        'cancelled',
        actor.role,
        now,
        cancelHours,
        effectiveReason,
        isEncounterDoctor,
      );

      if (!check.success) {
        return {
          success: false,
          code: check.code,
          message: check.error,
        };
      }

      saveAppointment({
        ...appt,
        status: 'cancelled' as const,
        reason: effectiveReason,
      });
      audit(actor, 'appointment.cancelled_by_agent', appt.id);

      return {
        success: true,
        status: 'cancelled',
        message: 'تم إلغاء الموعد وتحرير الفترة الزمنية لتصبح متاحة فوراً لمرضى آخرين.',
      };
    }

    return {
      success: false,
      code: 'UNHANDLED_ACTION',
      message: 'إجراء غير معروف.',
    };
  },
});
