import type { Doctor } from '../../types';

/**
 * Arabic + English rule-based normalization for precautionary triage and specialty matching.
 * Never performs clinical diagnosis.
 */
export function normalizeArabic(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[؟?!.,،؛:"'()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const EMERGENCY_PHRASES = [
  // Arabic (Modern Standard + Levantine)
  'الم في الصدر',
  'الم بالصدر',
  'وجع بالصدر',
  'وجع في الصدر',
  'وجع بصدري',
  'الم بصدري',
  'ضغط بصدري',
  'ضغط عصدري',
  'الم صدري',
  'قلبي عم يوجعني',
  'قلبي بيوجعني',
  'جلطه',
  'ذبحه',
  'سكته قلبيه',
  'سكته دماغيه',
  'توقف نبض',
  'ضيق تنفس',
  'ضيق بالتنفس',
  'صعوبه في التنفس',
  'صعوبه بالتنفس',
  'ما عم اقدر اتنفس',
  'ما فيني اتنفس',
  'مش قادر اتنفس',
  'مو قادر اتنفس',
  'نفسي مقطوع',
  'انقطع نفسي',
  'اختناق',
  'مخنوق',
  'عم اختنق',
  'فقدان وعي',
  'فقد الوعي',
  'فقدت الوعي',
  'فاقد الوعي',
  'غائب عن الوعي',
  'اغماء',
  'غيبوبه',
  'نزيف حاد',
  'نزيف شديد',
  'نزيف مستمر',
  'نزيف ما عم يوقف',
  'عم انزف',
  'استفراغ دم',
  'تقيؤ دم',
  'شلل',
  'شلل نصفي',
  'صعوبه نطق',
  'تسمم',
  'بلعت حبوب',
  'شربت دواء بالغلط',
  'حروق بالغه',
  'تشنجات حاده',
  'اختلاج',
  'عم موت',
  'عم بموت',
  'رح موت',
  'راح موت',
  'حاسس حالي عم موت',
  'انا بموت',
  'ساموت',
  'بدي اسعاف',
  'اطلب اسعاف',
  'اسعفوني',
  'انقذوني',
  'النجده',
  'حاله طارئه',
  'حاله خطيره جدا',
  'انتحار',
  'ايذاء نفسي',
  // English precautionary phrases
  'chest pain',
  'heart attack',
  'stroke',
  'cant breathe',
  'cannot breathe',
  'shortness of breath',
  'severe bleeding',
  'unconscious',
  'passed out',
  'overdose',
  'poisoning',
  'suicide',
  'self harm',
  'call an ambulance',
  'emergency',
].map(normalizeArabic);

const EMERGENCY_EXACT_WORDS = new Set(['بموت', 'اموت', 'اسعاف', 'ambulance'].map(normalizeArabic));

const EMERGENCY_CHEST_PAIN_PATTERN = new RegExp(
  '(?:^| )(?:' +
    '[وف]?ب?(?:ال)?(?:الم|الام|وجع|ضغط)' +
    '(?: و?(?:حاد|شديد|قوي|مفاجي)ه?){0,2}' +
    '(?: (?:في|علي))? [بع]?(?:الصدر|صدر(?:ي|ك|ه|ها)?)' +
    '|[وف]?صدري (?:عم )?ب?يوجعني' +
    ')(?: |$)',
);

const EMERGENCY_BREATHING_PATTERN = new RegExp(
  '(?:^| )[وف]?(?:' +
    '(?:ما|مو|مش|ماني) (?:عم )?(?:اقدر|بقدر|قادره?|فيني) ' +
    '(?:اتنفس|اخ[دذ] نفس)' +
    '|لا (?:اقدر|استطيع) (?:اتنفس|التنفس|اخ[دذ] نفس)' +
    '|ب?(?:ضيق|صعوبه)(?: (?:شديد|حاد)ه?)? (?:في )?ب?(?:التنفس|تنفس)' +
    ')(?: |$)',
);

const SPECIALTY_KEYWORDS: Array<{
  specialty: string;
  phrases: string[];
  exactWords?: string[];
}> = [
  {
    specialty: 'القلب والأوعية',
    phrases: [
      'قلب',
      'اوعيه',
      'قلبي',
      'قلبيه',
      'شرايين',
      'شريان',
      'ضغط الدم',
      'ضغط مرتفع',
      'ضغط عالي',
      'ضغطي عالي',
      'ضغطي مرتفع',
      'هبوط ضغط',
      'خفقان',
      'تسارع نبض',
      'دقات قلبي',
      'نبضات',
      'تخطيط قلب',
      'ايكو',
      'كوليسترول',
      'cardiology',
      'cardiologist',
      'palpitations',
    ].map(normalizeArabic),
  },
  {
    specialty: 'طب الأسنان',
    phrases: [
      'اسنان',
      'اسناني',
      'وجع سن',
      'الم سن',
      'سني',
      'ضرس',
      'ضرسي',
      'طاحونه',
      'طاحونتي',
      'اضراس',
      'لثه',
      'نزيف لثه',
      'تقويم اسنان',
      'تقويم',
      'تسوس',
      'حشوه',
      'خلع',
      'تبييض',
      'سحب عصب',
      'عصب سن',
      'dentist',
      'toothache',
      'dental',
    ].map(normalizeArabic),
    exactWords: ['سن', 'فك', 'عصب'].map(normalizeArabic),
  },
  {
    specialty: 'طب الأطفال',
    phrases: [
      'اطفال',
      'طفل',
      'طفلي',
      'طفلتي',
      'ابني',
      'ابنتي',
      'بنتي',
      'ولدي',
      'رضيع',
      'رضع',
      'بيبي',
      'مواليد',
      'لقاحات',
      'لقاح',
      'تطعيم',
      'تطعيمات',
      'نمو الطفل',
      'حراره طفل',
      'مغص اطفال',
      'pediatric',
      'pediatrician',
    ].map(normalizeArabic),
  },
  {
    specialty: 'الأمراض الجلدية',
    phrases: [
      'جلديه',
      'امراض جلديه',
      'بشره',
      'حبوب',
      'حب الشباب',
      'اكزيما',
      'حساسيه جلديه',
      'حساسيه',
      'حكه',
      'طفح',
      'بقع',
      'تصبغات',
      'صدفيه',
      'فطريات',
      'تساقط الشعر',
      'صلع',
      'ثعلبه',
      'ليزر جلديه',
      'dermatology',
      'dermatologist',
      'rash',
      'eczema',
    ].map(normalizeArabic),
    exactWords: ['جلد'].map(normalizeArabic),
  },
  {
    specialty: 'طب العيون',
    phrases: [
      'عيون',
      'عيني',
      'عيوني',
      'بصر',
      'فحص نظر',
      'ضعف نظر',
      'نظاره',
      'نظارات',
      'ليزك',
      'قرنيه',
      'احمرار عين',
      'حرقان عين',
      'غباش',
      'عم تغبش',
      'عدسات',
      'شبكيه',
      'ماء ابيض',
      'ophthalmology',
      'eye doctor',
      'blurry vision',
    ].map(normalizeArabic),
    exactWords: ['عين', 'نظر'].map(normalizeArabic),
  },
  {
    specialty: 'الطب العام',
    phrases: [
      'طبيب عام',
      'دكتور عام',
      'طب عام',
      'فحص شامل',
      'فحص عام',
      'حراره',
      'سخونه',
      'سعال',
      'كحه',
      'بلغم',
      'انفلونزا',
      'رشح',
      'زكام',
      'كريب',
      'صداع',
      'وجع راس',
      'راسي عم يوجعني',
      'الم في البطن',
      'الم بطن',
      'وجع بطن',
      'بطني عم يوجعني',
      'مغص',
      'معده',
      'معدتي',
      'اسهال',
      'اقياء',
      'استفراغ',
      'غثيان',
      'لعيان',
      'دوخه',
      'دوار',
      'تعب عام',
      'ارهاق',
      'خمول',
      'التهاب حلق',
      'حلقي',
      'زلاعيم',
      'باطنيه',
      'باطني',
      'قولون',
      'هضم',
      'وجع ظهر',
      'وجع مفاصل',
      'general doctor',
      'headache',
      'fever',
      'cough',
    ].map(normalizeArabic),
    exactWords: ['تعب'].map(normalizeArabic),
  },
];

export function detectEmergency(message: string): boolean {
  const norm = normalizeArabic(message);
  if (
    EMERGENCY_CHEST_PAIN_PATTERN.test(norm) ||
    EMERGENCY_BREATHING_PATTERN.test(norm) ||
    EMERGENCY_PHRASES.some((phrase) => norm.includes(phrase))
  ) {
    return true;
  }
  const tokens = norm.split(' ');
  return tokens.some((tok) => EMERGENCY_EXACT_WORDS.has(tok));
}

export function detectDoctor(message: string, doctors: Doctor[]): Doctor | undefined {
  const norm = normalizeArabic(message);

  for (const doc of doctors) {
    if (norm.includes(normalizeArabic(doc.name))) {
      return doc;
    }
  }

  const tokens = norm.split(' ');
  const hasTitle =
    message.includes('د.') ||
    tokens.some((t) =>
      ['د', 'دكتور', 'دكتوره', 'الدكتور', 'الدكتوره', 'طبيب', 'طبيبه', 'dr'].includes(t),
    );

  if (hasTitle) {
    for (const doc of doctors) {
      const parts = normalizeArabic(doc.name).split(/\s+/);
      if (parts.some((p) => p.length >= 3 && tokens.includes(p))) {
        return doc;
      }
    }
  }

  return undefined;
}

export function detectSpecialty(message: string): string | undefined {
  const norm = normalizeArabic(message);
  const tokens = new Set(norm.split(' '));
  for (const group of SPECIALTY_KEYWORDS) {
    if (group.phrases.some((kw) => norm.includes(kw))) {
      return group.specialty;
    }
    if (group.exactWords?.some((w) => tokens.has(w))) {
      return group.specialty;
    }
  }
  return undefined;
}
