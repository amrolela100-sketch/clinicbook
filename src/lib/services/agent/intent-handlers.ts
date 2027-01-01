import type { ActionResult, Doctor, User } from '../../types';
import { CLINIC_TIMEZONE, EMERGENCY_NUMBER, formatFeeUsd, LOCALE_AR } from '../../domain/locale';
import { resolveDoctorImagePath } from '../../domain/doctor-images';
import { formatDoctorName } from '../../format';
import { canAccess } from '../../auth/guards';
import handlePatientResponseTool from '../../agent/tools/handle_patient_response';
import getClinicSummaryTool, {
  type ClinicDailySummary,
} from '../../agent/tools/get_clinic_summary';
import type { AgentDoctorCard, AgentMessageResult } from './types';

export async function loadVerifiedDoctors(): Promise<Doctor[]> {
  const { demoEnabled, isSupabaseConfigured } = await import('../../auth/session');
  if (demoEnabled()) {
    const { all } = await import('../../demo-db');
    return all<Doctor>('doctor').filter((d) => d.verified);
  }
  if (isSupabaseConfigured()) {
    const { createSupabaseServer } = await import('../../supabase/server');
    const client = await createSupabaseServer();
    const { data } = await client.rpc('public_doctor_directory');
    const rows = (data as Array<Record<string, unknown>> | null) ?? [];
    return rows.map((d) => ({
      id: String(d.id ?? ''),
      name: String(d.full_name ?? 'طبيب معتمد'),
      specialty: String(d.specialty_name ?? 'الطب العام'),
      organizationId: String(d.organization_id ?? d.id ?? ''),
      clinicId: String(d.clinic_id ?? ''),
      clinic: String(d.clinic_name ?? 'العيادة الطبية'),
      city: String(d.city_name ?? 'دمشق'),
      district: String(d.district ?? ''),
      fee:
        d.consultation_fee === null || d.consultation_fee === undefined
          ? 0
          : Number(d.consultation_fee),
      followUpFee:
        d.follow_up_fee === null || d.follow_up_fee === undefined ? 0 : Number(d.follow_up_fee),
      rating: d.rating_avg === null || d.rating_avg === undefined ? 0 : Number(d.rating_avg),
      reviews: Number(d.reviews_count ?? 0),
      experience:
        d.years_of_experience === null || d.years_of_experience === undefined
          ? 0
          : Number(d.years_of_experience),
      bio: String(d.bio_ar ?? ''),
      color: '#e1eeeb',
      image: resolveDoctorImagePath(String(d.avatar_url ?? '')) ?? '/images/doctor-1.jpg',
      verified: true,
      license: String(d.license_number ?? ''),
      bookingHorizonDays: Number(d.booking_horizon_days ?? 30),
      cancelHours: Number(d.cancel_window_hours ?? 2),
    }));
  }
  return [];
}

async function getSlotsForDate(
  doctor: Doctor,
  dateStr: string,
  referenceNow: Date,
): Promise<{ start: string; end: string }[]> {
  const { demoEnabled, isSupabaseConfigured } = await import('../../auth/session');
  if (demoEnabled()) {
    const { slotsFor } = await import('../booking-service');
    return slotsFor(doctor.id, dateStr, referenceNow, doctor.clinicId || undefined).map((s) => ({
      start: s.start,
      end: s.end,
    }));
  }
  if (isSupabaseConfigured()) {
    const { getSupabaseSlots } = await import('../supabase-booking-service');
    const res = await getSupabaseSlots(doctor.id, dateStr, doctor.clinicId || undefined);
    return res.success ? res.data : [];
  }
  return [];
}

async function findEarliestSlotsForDoctor(
  doctor: Doctor,
  startDateStr: string,
  maxDaysAhead = 7,
  referenceNow: Date = new Date(),
): Promise<{ date: string; slots: { start: string; end: string }[]; isFutureDate: boolean }> {
  const todaySlots = await getSlotsForDate(doctor, startDateStr, referenceNow);
  if (todaySlots.length > 0) {
    return { date: startDateStr, slots: todaySlots, isFutureDate: false };
  }

  const baseDate = new Date(`${startDateStr}T12:00:00Z`);
  for (let offset = 1; offset <= maxDaysAhead; offset++) {
    const nextDateStr = new Date(baseDate.getTime() + offset * 86400000).toISOString().slice(0, 10);
    const futureSlots = await getSlotsForDate(doctor, nextDateStr, referenceNow);
    if (futureSlots.length > 0) {
      return { date: nextDateStr, slots: futureSlots, isFutureDate: true };
    }
  }

  return { date: startDateStr, slots: [], isFutureDate: false };
}

export function buildEmergencyResult(): ActionResult<AgentMessageResult> {
  return {
    success: true,
    data: {
      intent: 'emergency',
      emergency: true,
      reply:
        'تنبيه احترازي للطوارئ: العبارات المذكورة قد تشير إلى حالة خطيرة. إذا كانت الأعراض تحدث الآن، لا تنتظر حجز موعد عيادة.\n' +
        `• اتصل فوراً برقم الإسعاف والطوارئ في سوريا (${EMERGENCY_NUMBER}).\n` +
        '• لا تقُد السيارة بنفسك، واطلب من شخص قريب مرافقتك فوراً إلى أقرب قسم طوارئ.\n' +
        'هذا تنبيه قائم على قواعد لغوية، وليس تشخيصًا طبيًا. سلامتك هي الأولوية.',
      suggestedActions: [`الاتصال بالإسعاف ${EMERGENCY_NUMBER}`, 'أقرب قسم طوارئ'],
    },
  };
}

export async function handleAppointmentAction(
  appointmentId: string,
  isCancel: boolean,
  actor: User,
): Promise<ActionResult<AgentMessageResult>> {
  if (actor.role === 'super_admin') {
    return {
      success: true,
      data: {
        intent: 'general',
        reply: 'غير مصرح لمدير المنصة بتعديل مواعيد المرضى عبر المساعد.',
        suggestedActions: ['الانتقال إلى لوحة الإدارة'],
      },
    };
  }

  const { demoEnabled } = await import('../../auth/session');
  if (demoEnabled()) {
    const { appointments } = await import('../../demo-db');
    const targetAppt = appointments().find((a) => a.id === appointmentId);
    if (targetAppt && !canAccess(actor, targetAppt, 'appointment')) {
      return {
        success: true,
        data: {
          intent: 'general',
          reply: 'غير مصرح لك بتعديل هذا الموعد لأنه لا يتبع لحسابك أو نطاق عملك.',
          suggestedActions: ['الانتقال إلى مواعيدي'],
        },
      };
    }
  }

  const toolRes = (await handlePatientResponseTool.execute(
    {
      appointmentId,
      action: isCancel ? 'cancel_appointment' : 'confirm_attendance',
      reason: isCancel ? 'طلب إلغاء عبر المساعد الذكي' : '',
    },
    { actor },
  )) as { success: boolean; status?: string; message: string };

  return {
    success: true,
    data: {
      intent: toolRes.success ? (isCancel ? 'cancelled' : 'booked') : 'general',
      reply: toolRes.message,
      bookingDetails: { appointmentId, status: toolRes.status },
      suggestedActions: ['الانتقال إلى مواعيدي', 'حجز موعد جديد'],
    },
  };
}

export async function handleDoctorLookup(
  doctor: Doctor,
  baseDate: string,
  now: Date,
): Promise<ActionResult<AgentMessageResult>> {
  const earliest = await findEarliestSlotsForDoctor(doctor, baseDate, 7, now);
  const label = formatDoctorName(doctor.name);
  const doctorCard: AgentDoctorCard = {
    doctorId: doctor.id,
    doctorName: doctor.name,
    specialty: doctor.specialty,
    clinic: doctor.clinic,
    fee: doctor.fee,
    availableSlotsCount: earliest.slots.length,
    slots: earliest.slots,
    date: earliest.date,
    isFutureDate: earliest.isFutureDate,
  };

  const reply =
    earliest.slots.length === 0
      ? `عذراً، جدول ${label} مكتمل خلال الأيام القادمة. يمكنك تجربة طبيب آخر في تخصص ${doctor.specialty}.`
      : earliest.isFutureDate
        ? `لا توجد فترات شاغرة متبقية لليوم لدى ${label}. إليك أقرب مواعيد متاحة ليوم ${earliest.date}:`
        : `إليك الفترات المتاحة لدى ${label} (${doctor.specialty}) ليوم ${earliest.date}:`;

  const suggestedActions =
    earliest.slots.length > 0
      ? earliest.slots.slice(0, 3).map((s) => {
          const timeStr = new Date(s.start).toLocaleTimeString(LOCALE_AR, {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: CLINIC_TIMEZONE,
          });
          return `موعد الساعة ${timeStr}`;
        })
      : ['البحث عن طبيب آخر في التخصص', 'استعراض جميع التخصصات'];

  return {
    success: true,
    data: {
      intent: 'slots_found',
      reply,
      doctors: [doctorCard],
      suggestedActions,
    },
  };
}

export async function handleSpecialtyLookup(
  targetSpecialty: string,
  matchingDocs: Doctor[],
  baseDate: string,
  now: Date,
): Promise<ActionResult<AgentMessageResult>> {
  const cards: AgentDoctorCard[] = await Promise.all(
    matchingDocs.map(async (doc) => {
      const earliest = await findEarliestSlotsForDoctor(doc, baseDate, 7, now);
      return {
        doctorId: doc.id,
        doctorName: doc.name,
        specialty: doc.specialty,
        clinic: doc.clinic,
        fee: doc.fee,
        availableSlotsCount: earliest.slots.length,
        slots: earliest.slots,
        date: earliest.date,
        isFutureDate: earliest.isFutureDate,
      };
    }),
  );

  const availableDocs = cards.filter((c) => c.availableSlotsCount > 0);
  const isFuture = availableDocs.some((d) => d.isFutureDate);
  const chosenDate = availableDocs[0]?.date ?? baseDate;

  const reply =
    availableDocs.length === 0
      ? `عذراً، جميع المواعيد مكتملة حالياً في تخصص (${targetSpecialty}) للأيام القريبة القادمة.`
      : isFuture
        ? `انتهت مواعيد اليوم في تخصص (${targetSpecialty}). إليك أقرب فترات شاغرة متاحة ليوم ${chosenDate}:`
        : `وجدت أطباء معتمدين في تخصص (${targetSpecialty}) مع فترات متاحة ليوم ${chosenDate}:`;

  return {
    success: true,
    data: {
      intent: 'slots_found',
      reply,
      doctors: cards,
      suggestedActions: availableDocs
        .slice(0, 3)
        .map((d) => `حجز مع ${formatDoctorName(d.doctorName)}`),
    },
  };
}

export async function handleAppointmentInquiry(
  actor: User | null | undefined,
  verifiedDoctors: Doctor[],
): Promise<ActionResult<AgentMessageResult>> {
  if (!actor || actor.role !== 'patient') {
    return {
      success: true,
      data: {
        intent: 'general',
        reply:
          'يرجى تسجيل الدخول إلى حسابك لاستعراض مواعيدك المؤكدة ومتابعة تفاصيلها مباشرة عبر المنصة.',
        suggestedActions: ['تسجيل الدخول', 'استعراض التخصصات', 'البحث عن طبيب'],
      },
    };
  }

  const { demoEnabled, isSupabaseConfigured } = await import('../../auth/session');
  let userAppts: Array<{ id?: string; doctorId: string; start: string; status: string }> = [];

  if (demoEnabled()) {
    const { appointments } = await import('../../demo-db');
    userAppts = appointments()
      .filter((a) => a.patientId === actor.id)
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  } else if (isSupabaseConfigured()) {
    const { createSupabaseServer } = await import('../../supabase/server');
    const client = await createSupabaseServer();
    const { data } = await client
      .from('appointments')
      .select('id, doctor_id, start_at, status')
      .eq('patient_id', actor.id)
      .order('start_at', { ascending: true })
      .limit(50);
    userAppts = (
      (data as Array<{
        id: string;
        doctor_id: string;
        start_at: string;
        status: string;
      }> | null) ?? []
    ).map((a) => ({
      id: a.id,
      doctorId: a.doctor_id,
      start: a.start_at,
      status: a.status,
    }));
  }

  const activeAppts = userAppts.filter((a) => ['pending', 'confirmed'].includes(a.status));

  if (activeAppts.length === 0) {
    const pastCount = userAppts.filter((a) => a.status === 'completed').length;
    return {
      success: true,
      data: {
        intent: 'general',
        reply:
          pastCount > 0
            ? `ليس لديك مواعيد قادمة مجدولة حالياً (لديك ${pastCount} زيارة سابقة مكتملة في سجلك). يمكنك حجز موعد جديد أو مراجعة سجلاتك من صفحة "مواعيدي".`
            : 'ليس لديك مواعيد قادمة مجدولة حالياً. يمكنك حجز موعد جديد مع أحد أطبائنا بسهولة.',
        suggestedActions: ['الانتقال إلى مواعيدي', 'حجز موعد مع طبيب عام', 'استعراض أطباء القلب'],
      },
    };
  }

  const apptsList = activeAppts
    .map((a) => {
      const doc = verifiedDoctors.find((d) => d.id === a.doctorId);
      const dateFormatted = new Date(a.start).toLocaleDateString(LOCALE_AR, {
        timeZone: CLINIC_TIMEZONE,
      });
      const timeFormatted = new Date(a.start).toLocaleTimeString(LOCALE_AR, {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: CLINIC_TIMEZONE,
      });
      const statusLabel = a.status === 'confirmed' ? 'مؤكد' : 'قيد الانتظار';
      return `• ${formatDoctorName(doc?.name ?? 'الطبيب المعالج')} (${doc?.specialty ?? ''}) — يوم ${dateFormatted} الساعة ${timeFormatted} [${statusLabel}]`;
    })
    .join('\n');

  return {
    success: true,
    data: {
      intent: 'general',
      reply: `مواعيدك القادمة المسجلة:\n\n${apptsList}\n\nيمكنك إدارة مواعيدك من صفحة "مواعيدي".`,
      suggestedActions: ['الانتقال إلى مواعيدي', 'حجز موعد إضافي'],
    },
  };
}

export async function handleClinicSummary(
  actor: User | null | undefined,
  baseDate: string,
): Promise<ActionResult<AgentMessageResult> | null> {
  const isStaff =
    Boolean(actor) &&
    Boolean(actor?.organizationId) &&
    ['clinic_owner', 'doctor', 'receptionist'].includes(actor?.role ?? '');

  if (!isStaff || !actor) {
    return {
      success: true,
      data: {
        intent: 'general',
        reply: 'ملخص العيادة والتقارير التشغيلية متاحة حصرياً لطاقم العيادة المسجل في مساحة العمل.',
        suggestedActions: ['تسجيل الدخول', 'استعراض التخصصات', 'البحث عن طبيب'],
      },
    };
  }

  const summaryResult = (await getClinicSummaryTool.execute({ date: baseDate }, { actor })) as {
    success: boolean;
    summary: ClinicDailySummary;
  };

  if (!summaryResult.success) return null;

  const s = summaryResult.summary;
  const docBreakdown = s.doctorLoad
    .filter((d) => d.appointmentCount > 0)
    .map(
      (d) => `• ${formatDoctorName(d.doctorName)} (${d.specialty}): ${d.appointmentCount} مواعيد`,
    )
    .join('\n');

  const reply =
    `الملخص التشغيلي للعيادة ليوم ${s.date}:\n\n` +
    `• إجمالي المواعيد: ${s.totalAppointments}\n` +
    `• مؤكدة: ${s.confirmedCount} | قيد الانتظار: ${s.pendingCount}\n` +
    `• بالعيادة (حضور): ${s.checkedInCount} | مكتملة: ${s.completedCount}\n` +
    `• الإيرادات التقديرية: ${formatFeeUsd(s.totalEstimatedRevenue)}\n\n` +
    (docBreakdown
      ? `توزيع الحالات على الأطباء:\n${docBreakdown}`
      : 'لا توجد مواعيد محجوزة اليوم بعد.');

  return {
    success: true,
    data: {
      intent: 'clinic_summary',
      reply,
      clinicSummary: s,
      suggestedActions: ['تأكيد المواعيد المعلقة', 'فحص مواعيد الغد', 'حجز موعد جديد'],
    },
  };
}
