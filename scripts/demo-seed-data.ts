/**
 * Demo data for a Supabase-backed ClinicBook deployment.
 *
 * Everything here is tagged so the teardown can find exactly what the seeder
 * created and nothing else:
 *  - every login is `demo.*@clinicbook.demo`,
 *  - every clinic slug starts with `demo-`,
 *  - every license number starts with `DEMO-`.
 *
 * The rows are shaped to satisfy the public directory and slot RPCs:
 * approved organization, active subscription with a future period end, approved
 * and listed doctor, and weekly availability on every day of the week.
 */

export const DEMO_EMAIL_DOMAIN = 'clinicbook.demo';
export const DEMO_PASSWORD = process.env.DEMO_SEED_PASSWORD ?? 'DemoSeed2026!';
export const DEMO_SLUG_PREFIX = 'demo-';
export const DEMO_LICENSE_PREFIX = 'DEMO-';
export const DEMO_TZ = 'Asia/Damascus';

export interface SeedDoctor {
  /** Local part of the doctor's demo email. */
  handle: string;
  fullName: string;
  /** Arabic specialty name, matched against the seeded specialties table. */
  specialty: string;
  title: string;
  bio: string;
  license: string;
  fee: number;
  followUpFee: number;
  years: number;
  /** Published reviews to attach, each backed by its own completed appointment. */
  reviews: { rating: number; comment: string }[];
}

export interface SeedClinic {
  slug: string;
  organizationName: string;
  city: string;
  district: string;
  address: string;
  phone: string;
  owner: { handle: string; fullName: string };
  doctors: SeedDoctor[];
}

/** Two weekly blocks per doctor, every day, so a demo always has open slots. */
export const DEMO_AVAILABILITY = [
  { dayOfWeek: 0, start: '09:00', end: '13:00', slotMinutes: 20 },
  { dayOfWeek: 0, start: '16:00', end: '19:00', slotMinutes: 20 },
  { dayOfWeek: 1, start: '09:00', end: '13:00', slotMinutes: 20 },
  { dayOfWeek: 1, start: '16:00', end: '19:00', slotMinutes: 20 },
  { dayOfWeek: 2, start: '09:00', end: '13:00', slotMinutes: 20 },
  { dayOfWeek: 2, start: '16:00', end: '19:00', slotMinutes: 20 },
  { dayOfWeek: 3, start: '09:00', end: '13:00', slotMinutes: 20 },
  { dayOfWeek: 3, start: '16:00', end: '19:00', slotMinutes: 20 },
  { dayOfWeek: 4, start: '09:00', end: '13:00', slotMinutes: 20 },
  { dayOfWeek: 4, start: '16:00', end: '19:00', slotMinutes: 20 },
  { dayOfWeek: 5, start: '10:00', end: '14:00', slotMinutes: 20 },
  { dayOfWeek: 6, start: '10:00', end: '14:00', slotMinutes: 20 },
];

export const DEMO_PATIENTS = [
  { handle: 'patient.lina', fullName: 'لينا العبد' },
  { handle: 'patient.omar', fullName: 'عمر الحاج' },
  { handle: 'patient.rana', fullName: 'رنا الصالح' },
];

export const DEMO_CLINICS: SeedClinic[] = [
  {
    slug: 'demo-alamal-damascus',
    organizationName: 'مركز الأمل الطبي',
    city: 'دمشق',
    district: 'المزة',
    address: 'شارع بغداد، بناء ١٢، الطابق الثاني',
    phone: '+963 11 223 3445',
    owner: { handle: 'owner.alamal', fullName: 'د. غياث البكري' },
    doctors: [
      {
        handle: 'doctor.samer',
        fullName: 'د. سامر الحلبي',
        specialty: 'الطب العام',
        title: 'طبيب اختصاصي',
        bio: 'طبيب عام، متابعة الأمراض المزمنة والفحص الشامل، خبرة اثنتي عشرة سنة.',
        license: 'DEMO-DAM-1001',
        fee: 150,
        followUpFee: 90,
        years: 12,
        reviews: [
          { rating: 5, comment: 'شرح الحالة بهدوء ووضوح، والموعد كان في وقته.' },
          { rating: 5, comment: 'متابعة ممتازة واهتمام حقيقي بالتفاصيل.' },
        ],
      },
      {
        handle: 'doctor.nour',
        fullName: 'د. نور الشامي',
        specialty: 'طب الأطفال',
        title: 'طبيبة اختصاصية',
        bio: 'اختصاصية طب أطفال، متابعة النمو والتطعيمات وحديثي الولادة.',
        license: 'DEMO-DAM-1002',
        fee: 120,
        followUpFee: 70,
        years: 8,
        reviews: [{ rating: 5, comment: 'لطيفة جداً مع الأطفال، وشرحت كل شيء بالتفصيل.' }],
      },
      {
        handle: 'doctor.fadi',
        fullName: 'د. فادي مرعي',
        specialty: 'الأمراض الجلدية',
        title: 'طبيب اختصاصي',
        bio: 'أمراض جلدية وعلاج حب الشباب والأكزيما، خبرة ست سنوات.',
        license: 'DEMO-DAM-1003',
        fee: 90,
        followUpFee: 50,
        years: 6,
        reviews: [],
      },
      {
        handle: 'doctor.ghada',
        fullName: 'د. غادة سلوم',
        specialty: 'القلب والأوعية',
        title: 'طبيبة اختصاصية',
        bio: 'اختصاصية قلب وأوعية، متابعة ضغط الدم وفحص القلب.',
        license: 'DEMO-DAM-1004',
        fee: 180,
        followUpFee: 110,
        years: 14,
        reviews: [{ rating: 4, comment: 'موعد منظم ومعلومات واضحة.' }],
      },
    ],
  },
  {
    slug: 'demo-shifa-aleppo',
    organizationName: 'عيادة الشفاء',
    city: 'حلب',
    district: 'العزيزية',
    address: 'شارع تشرين، بناء ٤٥',
    phone: '+963 21 445 5667',
    owner: { handle: 'owner.shifa', fullName: 'د. أحمد القاسم' },
    doctors: [
      {
        handle: 'doctor.lina',
        fullName: 'د. لينا قصار',
        specialty: 'طب الأسنان',
        title: 'طبيبة أسنان',
        bio: 'تجميل الأسنان والحشوات والتنظيف الدوري.',
        license: 'DEMO-ALP-2001',
        fee: 100,
        followUpFee: 60,
        years: 7,
        reviews: [
          { rating: 5, comment: 'دقيقة وهادئة، والنتيجة أفضل مما توقعت.' },
          { rating: 5, comment: 'العيادة نظيفة والموعد بلا انتظار.' },
        ],
      },
      {
        handle: 'doctor.karim',
        fullName: 'د. كريم نعسان',
        specialty: 'الأمراض الجلدية',
        title: 'طبيب اختصاصي',
        bio: 'أمراض الجلد والتجميل غير الجراحي.',
        license: 'DEMO-ALP-2002',
        fee: 160,
        followUpFee: 95,
        years: 11,
        reviews: [{ rating: 4, comment: 'العلاج نجح، والمتابعة كانت سريعة.' }],
      },
      {
        handle: 'doctor.hala',
        fullName: 'د. هالة درويش',
        specialty: 'طب العيون',
        title: 'طبيبة اختصاصية',
        bio: 'فحص النظر ومتابعة ضغط العين.',
        license: 'DEMO-ALP-2003',
        fee: 130,
        followUpFee: 80,
        years: 9,
        reviews: [],
      },
    ],
  },
];

/** Every login the seeder owns, in one list for the teardown. */
export function demoEmails(): string[] {
  const emails = new Set<string>();
  for (const clinic of DEMO_CLINICS) {
    emails.add(`${clinic.owner.handle}@${DEMO_EMAIL_DOMAIN}`);
    for (const doctor of clinic.doctors) {
      emails.add(`${doctor.handle}@${DEMO_EMAIL_DOMAIN}`);
    }
  }
  for (const patient of DEMO_PATIENTS) {
    emails.add(`${patient.handle}@${DEMO_EMAIL_DOMAIN}`);
  }
  return [...emails];
}
