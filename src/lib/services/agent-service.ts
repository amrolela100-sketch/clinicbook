import { formatInTimeZone } from 'date-fns-tz';
import type { ActionResult, User } from '../types';
import { CLINIC_TIMEZONE } from '../domain/locale';
import { callAgentRouter } from './agentrouter-client';
import {
  buildEmergencyResult,
  handleAppointmentAction,
  handleAppointmentInquiry,
  handleClinicSummary,
  handleDoctorLookup,
  handleSpecialtyLookup,
  loadVerifiedDoctors,
} from './agent/intent-handlers';
import { buildSmartLocalReply } from './agent/local-responder';
import {
  detectDoctor,
  detectEmergency,
  detectSpecialty,
  normalizeArabic,
} from './agent/triage-rules';
import {
  messageInputSchema,
  type AgentDoctorCard,
  type AgentMessageResult,
  type ProcessMessageInput,
} from './agent/types';

export { normalizeArabic };
export type { AgentDoctorCard, AgentMessageResult, ProcessMessageInput };

function hasConfiguredAiGateway(): boolean {
  return Boolean(
    process.env.GROQ_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    process.env.OPENAI_API_KEY ||
    process.env.AI_API_KEY ||
    process.env.AGENTROUTER_API_KEY,
  );
}

export async function processAgentMessage(
  input: ProcessMessageInput,
  currentUserParam?: User | null,
): Promise<ActionResult<AgentMessageResult>> {
  const parsed = messageInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      code: 'VALIDATION_ERROR',
      error: 'يرجى إرسال رسالة صالحة وغير فارغة.',
    };
  }

  const { message, date } = parsed.data;
  const normMessage = normalizeArabic(message);
  const now = input.now
    ? typeof input.now === 'string'
      ? new Date(input.now)
      : input.now
    : new Date();

  // 1. Precautionary rule-based emergency check runs first, before any tool or LLM.
  if (detectEmergency(message)) {
    return buildEmergencyResult();
  }

  const baseDate = date ?? formatInTimeZone(now, CLINIC_TIMEZONE, 'yyyy-MM-dd');

  // 2. Explicit appointment confirm/cancel command scoped to verified actor.
  const apptActionMatch =
    /(?:تاكيد|تأكيد|اكد|أكّد|الغاء|إلغاء|الغي|ألغي)\s+(?:موعد|الموعد|حجز|الحجز)\s+([A-Za-z0-9_-]{4,64})/i.exec(
      message,
    );
  if (apptActionMatch && currentUserParam) {
    const appointmentId = apptActionMatch[1];
    const isCancel = /(?:الغاء|إلغاء|الغي|ألغي)/.test(apptActionMatch[0]);
    return handleAppointmentAction(appointmentId, isCancel, currentUserParam);
  }

  // 3. Doctor lookup by name.
  const verifiedDoctors = await loadVerifiedDoctors();
  const specificDoctor = detectDoctor(message, verifiedDoctors);
  if (specificDoctor) {
    return handleDoctorLookup(specificDoctor, baseDate, now);
  }

  // 4. Specialty or symptom-to-specialty lookup.
  const targetSpecialty = detectSpecialty(message);
  if (targetSpecialty) {
    const matchingDocs = verifiedDoctors.filter((d) => d.specialty.includes(targetSpecialty));
    if (matchingDocs.length > 0) {
      return handleSpecialtyLookup(targetSpecialty, matchingDocs, baseDate, now);
    }
  }

  // 5. Patient appointment inquiries.
  const isAppointmentInquiry = [
    'مواعيدي',
    'موعدي القادم',
    'ميعادي',
    'حجوزاتي',
    'عندي موعد',
    'فحص مواعيدي',
    'هل لدي موعد',
  ]
    .map(normalizeArabic)
    .some((kw) => normMessage.includes(kw));
  if (isAppointmentInquiry) {
    return handleAppointmentInquiry(currentUserParam, verifiedDoctors);
  }

  // 6. Cancellation policy inquiry.
  const isCancellationInquiry = [
    'الغاء موعد',
    'الغي موعدي',
    'اعتذار عن موعد',
    'تغيير موعد',
    'تعديل موعد',
  ].some((kw) => normMessage.includes(kw));
  if (isCancellationInquiry) {
    return {
      success: true,
      data: {
        intent: 'general',
        reply:
          'يمكنك إلغاء أو تعديل موعدك مباشرة من خلال صفحة "مواعيدي" قبل ساعتين على الأقل من موعد الزيارة، لتحرير الفترة لمرضى آخرين.',
        suggestedActions: ['الانتقال إلى مواعيدي', 'استعراض الأطباء المتاحين'],
      },
    };
  }

  // 7. Short greeting.
  const isGreeting = [
    'مرحبا',
    'اهلا',
    'السلام عليكم',
    'صباح الخير',
    'مساء الخير',
    'يعطيك العافيه',
    'شكرا',
  ].some((kw) => normMessage.includes(kw));
  if (isGreeting && message.trim().length <= 25) {
    return {
      success: true,
      data: {
        intent: 'general',
        reply:
          'أهلاً بك في منصة ClinicBook.\n\nكيف يمكنني مساعدتك اليوم؟ يمكنني توجيهك إلى التخصص المناسب أو إيجاد أقرب موعد شاغر لك.',
        suggestedActions: [
          'أريد حجز موعد مع طبيب عام',
          'عندي ألم في الأسنان',
          'مواعيد أطباء الأطفال اليوم',
        ],
      },
    };
  }

  // 8. Scoped operational clinic summary for staff only.
  const isClinicSummary = [
    'ملخص اليوم',
    'احصائيات العياده',
    'تقرير اليوم',
    'تقرير العياده',
    'ضغط العمل',
    'ايرادات اليوم',
  ].some((kw) => normMessage.includes(kw));
  if (isClinicSummary) {
    const summaryRes = await handleClinicSummary(currentUserParam, baseDate);
    if (summaryRes) return summaryRes;
  }

  // 9. Configured AI gateway (non-test) with safe local fallback.
  const availableSpecs = Array.from(new Set(verifiedDoctors.map((d) => d.specialty)));

  if (hasConfiguredAiGateway() && process.env.NODE_ENV !== 'test') {
    const aiResult = await callAgentRouter(message, {
      specialties: availableSpecs,
      doctors: verifiedDoctors.map((d) => ({
        name: d.name,
        specialty: d.specialty,
        clinic: d.clinic,
        fee: d.fee,
      })),
    });

    if (aiResult.success && aiResult.reply) {
      return {
        success: true,
        data: {
          intent: 'general',
          reply: aiResult.reply,
          suggestedActions: [
            'أريد حجز موعد مع طبيب قلب',
            'مواعيد أطباء الأطفال',
            'عندي ألم في الأسنان',
          ],
        },
      };
    }
    console.warn('[AI Gateway Fallback]:', aiResult.error);
  }

  const localSmart = buildSmartLocalReply(message, verifiedDoctors, availableSpecs);
  return {
    success: true,
    data: {
      intent: 'general',
      reply: localSmart.reply,
      suggestedActions: localSmart.suggestedActions,
    },
  };
}
