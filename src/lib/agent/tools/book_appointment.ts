import { z } from 'zod';
import { defineTool } from '../types';
import { currentUser, demoEnabled } from '@/lib/auth/session';

/**
 * Atomic appointment booking tool invoked by the AI assistant.
 * Identity is always derived from the verified server session actor, never tool input.
 */
export default defineTool({
  name: 'book_appointment',
  description: 'حجز موعد مؤكد لمريض مع طبيب محدد في فترة زمنية شاغرة',
  inputSchema: z.object({
    doctorId: z.string().min(1).describe('معرف الطبيب'),
    start: z.string().datetime().describe('توقيت بداية الموعد بصيغة ISO-8601 UTC'),
    patientName: z.string().min(2).max(100).describe('اسم المريض الكامل'),
    phone: z.string().min(7).max(25).describe('رقم هاتف المريض للتواصل والتأكيد'),
    visitType: z.enum(['first_visit', 'follow_up', 'consultation']).default('first_visit'),
    notes: z.string().max(500).optional().describe('ملاحظات إضافية حول الزيارة'),
  }),
  async execute({ doctorId, start, patientName, phone, visitType, notes }, context) {
    const actor = context?.actor ?? (await currentUser().catch(() => null));
    if (!actor || actor.role !== 'patient') {
      return {
        success: false,
        code: 'UNAUTHORIZED',
        error: 'حجز الموعد يتطلب حساب مريض مسجّل ومسجل دخوله.',
      };
    }

    const bookingPayload = {
      doctorId,
      start,
      visitType,
      patientName,
      phone,
      notes: notes
        ? `[تم الحجز عبر مساعد ClinicBook الذكي] ${notes}`
        : '[تم الحجز عبر مساعد ClinicBook الذكي]',
    };

    const bookingResult = demoEnabled()
      ? (await import('@/lib/services/booking-service')).createBooking(actor, bookingPayload)
      : await (
          await import('@/lib/services/supabase-booking-service')
        ).createSupabaseBooking(bookingPayload);

    if (!bookingResult.success) {
      return {
        success: false,
        code: bookingResult.code,
        error: bookingResult.error,
      };
    }

    const appt = bookingResult.data as Record<string, unknown>;
    return {
      success: true,
      appointmentId: appt.id,
      patientName: appt.patientName ?? appt.walk_in_patient_name ?? patientName,
      doctorId: appt.doctorId ?? appt.doctor_id ?? doctorId,
      start: appt.start ?? appt.start_at ?? start,
      end: appt.end ?? appt.end_at,
      status: appt.status,
      fee: appt.fee ?? appt.fee_amount,
      message: 'تم حجز الموعد بنجاح وبشكل ذري بدون تعارض.',
    };
  },
});
