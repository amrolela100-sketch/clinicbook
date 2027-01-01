import type { Doctor } from '../../types';
import { EMERGENCY_NUMBER, formatDoctorCount, formatFeeUsd } from '../../domain/locale';
import { formatDoctorName } from '../../format';
import { normalizeArabic } from './triage-rules';

/**
 * Plain, emoji-free, Markdown-free Arabic fallback responder using USD ($) and Syria emergency 110.
 */
export function buildSmartLocalReply(
  message: string,
  verifiedDoctors: Doctor[],
  availableSpecs: string[],
): { reply: string; suggestedActions: string[] } {
  const norm = normalizeArabic(message);
  const specsList =
    availableSpecs.length > 0
      ? availableSpecs.join('، ')
      : 'الطب العام، القلب والأوعية، طب الأطفال، طب الأسنان، الأمراض الجلدية، طب العيون';

  const isIdentityQuestion = [
    'من انت',
    'مين انت',
    'ما هو دورك',
    'شو بتعمل',
    'شو شغلتك',
    'عرفني عنك',
    'عرف عن نفسك',
    'ما هي خدماتك',
    'بشو بتساعدني',
    'كيف تساعدني',
  ].some((kw) => norm.includes(kw));

  if (isIdentityQuestion) {
    return {
      reply:
        `أنا مساعد الحجز والإرشاد العام لمنصة ClinicBook.\n\n` +
        `أقوم بثلاث مهام رئيسية:\n` +
        `1. تنبيهات احترازية: أستخدم قواعد لغوية لإصدار ردود مولّدة نصيًا تنبّه إلى عبارات قد تشير إلى أعراض خطيرة، ولعرض تخصصات مرتبطة بالكلمات المذكورة. هذا التوجيه ليس تشخيصًا طبيًا ولا يغني عن تقييم الطبيب.\n` +
        `2. البحث عن المواعيد: أعرض لك أقرب الأوقات الشاغرة لدى ${formatDoctorCount(verifiedDoctors.length)} معتمدين في تخصصات (${specsList}).\n` +
        `3. إدارة حجوزاتك: مساعدتك في حجز موعد أو متابعة مواعيدك القادمة.\n\n` +
        `أخبرني بما تشعر به أو اختر أحد الاقتراحات أدناه للبدء.`,
      suggestedActions: [
        'ما التخصصات المتوفرة؟',
        'كم أسعار الكشفيات؟',
        'أريد حجز موعد مع طبيب عام',
      ],
    };
  }

  const isPricingQuestion = [
    'كم الكشفيه',
    'سعر الكشفيه',
    'اسعار الكشفيات',
    'الاسعار',
    'كم السعر',
    'كم سعر',
    'قديش الكشفيه',
    'قديش المعاينه',
    'اجور المعاينه',
    'تكلفه الكشف',
    'رسوم الحجز',
  ].some((kw) => norm.includes(kw));

  if (isPricingQuestion && verifiedDoctors.length > 0) {
    const fees = verifiedDoctors.map((d) => d.fee).filter((f) => f > 0);
    if (fees.length > 0) {
      const minFee = Math.min(...fees);
      const maxFee = Math.max(...fees);
      const sampleDocs = verifiedDoctors
        .slice(0, 4)
        .map(
          (d) =>
            `• ${formatDoctorName(d.name)} (${d.specialty}): الكشفية ${formatFeeUsd(d.fee)} | المراجعة ${formatFeeUsd(d.followUpFee)}`,
        )
        .join('\n');

      return {
        reply:
          `أسعار الكشفيات المعتمدة على منصة ClinicBook:\n\n` +
          `تتراوح كشفية الاستشارة الأولى حالياً بين ${formatFeeUsd(minFee)} و ${formatFeeUsd(maxFee)} بحسب التخصص، والحجز عبر المنصة دون رسوم إضافية:\n\n` +
          `${sampleDocs}\n\n` +
          `هل ترغب في استعراض المواعيد المتاحة لأحد هؤلاء الأطباء؟`,
        suggestedActions: verifiedDoctors
          .slice(0, 3)
          .map((d) => `حجز مع ${formatDoctorName(d.name)}`),
      };
    }
  }

  const isLocationQuestion = [
    'اين العيادات',
    'وين العيادات',
    'وين موقعكم',
    'المدن المتاحه',
    'باي مدينه',
    'العنوان',
    'الفروع',
    'دمشق',
    'حلب',
    'حمص',
    'اللاذقيه',
  ].some((kw) => norm.includes(kw));

  if (isLocationQuestion) {
    const cities = Array.from(new Set(verifiedDoctors.map((d) => d.city).filter(Boolean)));
    const clinicsSummary = verifiedDoctors
      .slice(0, 4)
      .map(
        (d) =>
          `• ${d.clinic} — ${d.city}${d.district ? ` (${d.district})` : ''} — ${formatDoctorName(d.name)}`,
      )
      .join('\n');

    return {
      reply:
        `المراكز والعيادات المعتمدة على ClinicBook:\n\n` +
        `تتوزع عياداتنا حالياً في: ${cities.join('، ') || 'دمشق'}:\n\n` +
        `${clinicsSummary || 'يمكنك تصفح جميع العيادات من صفحة البحث.'}\n\n` +
        `اذكر التخصص المطلوب لأعرض لك أقرب موعد متاح.`,
      suggestedActions: [
        'استعراض الأطباء المتاحين',
        'أريد حجز موعد مع طبيب قلب',
        'مواعيد أطباء الأطفال',
      ],
    };
  }

  const isHowToBookOrSpecs = [
    'التخصصات',
    'الاختصاصات',
    'كيف احجز',
    'طريقه الحجز',
    'بدي احجز',
    'اريد حجز موعد',
    'اريد موعد',
    'حجز موعد',
    'اقرب موعد',
  ].some((kw) => norm.includes(kw));

  if (isHowToBookOrSpecs) {
    return {
      reply:
        `التخصصات الطبية المتوفرة حالياً عبر ClinicBook:\n• ${specsList}.\n\n` +
        `للبحث عن موعد: اكتب اسم التخصص أو الطبيب أو العرض الذي تشعر به (مثال: "عندي وجع أسنان" أو "أريد طبيب قلب") وسأعرض لك الأوقات المتاحة مباشرة.`,
      suggestedActions: [
        'أريد حجز موعد مع طبيب عام',
        'أريد حجز موعد مع طبيب قلب',
        'عندي ألم في الأسنان',
      ],
    };
  }

  return {
    reply:
      `مرحباً بك في مساعد الحجز والإرشاد العام لمنصة ClinicBook.\n` +
      `أستخدم قواعد لغوية لعرض تخصصات وتنبيهات احترازية. هذا التوجيه ليس تشخيصًا طبيًا، وعدم ظهور تنبيه لا يعني أن الأعراض آمنة.\n\n` +
      `لم أتمكن من ربط رسالتك بتخصص محدد. يرجى توضيح:\n` +
      `1. العرض الأبرز ومكانه (مثال: صداع، ألم أسنان، خفقان، حرارة، حساسية جلدية، تشوش نظر).\n` +
      `2. منذ متى بدأ العرض، وهل المريض بالغ أم طفل؟\n\n` +
      `ملاحظة: إذا كنت تشعر بأي خطورة طارئة أو ضيق تنفس حاد، اتصل فوراً بالإسعاف (${EMERGENCY_NUMBER}).`,
    suggestedActions: [
      'استشارة طبيب عام (ألم بطن، حرارة)',
      'أريد حجز موعد مع طبيب قلب',
      'عندي ألم في الأسنان',
      'كم أسعار الكشفيات؟',
    ],
  };
}
