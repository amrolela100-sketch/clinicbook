/**
 * Translates PostgreSQL / PostgREST error codes into safe Arabic HTTP responses.
 * Never leaks raw database error strings on unexpected 500 errors.
 */

export interface PostgresErrorLike {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

export interface TranslatedDomainError {
  status: number;
  code: string;
  error: string;
}

const KNOWN_BUSINESS_MESSAGES: ReadonlyArray<
  readonly [pattern: RegExp, status: number, code: string, error: string]
> = [
  [/INVALID_CITY/i, 422, 'INVALID_CITY', 'المدينة المختارة غير مدعومة.'],
  [/INVALID_SPECIALTY/i, 422, 'INVALID_SPECIALTY', 'التخصص المختار غير موجود.'],
  [
    /BRANCH_LIMIT_EXCEEDED|CLINIC_LIMIT_REACHED/i,
    422,
    'LIMIT_REACHED',
    'وصلت إلى الحد الأقصى للفروع في باقتك.',
  ],
  [
    /DOCTOR_LIMIT_EXCEEDED/i,
    403,
    'DOCTOR_LIMIT_EXCEEDED',
    'وصلت الباقة إلى الحد الأقصى لعدد الأطباء.',
  ],
  [
    /STAFF_LIMIT_EXCEEDED/i,
    403,
    'STAFF_LIMIT_EXCEEDED',
    'وصلت الباقة إلى الحد الأقصى لعدد الموظفين.',
  ],
  [
    /SLOT_CONFLICT|APPOINTMENT_CONFLICT/i,
    409,
    'SLOT_CONFLICT',
    'هذا الموعد محجوز مسبقاً. اختر وقتاً آخر.',
  ],
  [/INVALID_TRANSITION/i, 422, 'INVALID_TRANSITION', 'لا يمكن تنفيذ هذا الانتقال لحالة الموعد.'],
  [
    /SUBSCRIPTION_INACTIVE|SUBSCRIPTION_EXPIRED/i,
    403,
    'SUBSCRIPTION_INACTIVE',
    'اشتراك المنشأة غير نشط حالياً.',
  ],
  [/ALREADY_PAID/i, 409, 'ALREADY_PAID', 'هذا الموعد مسدد مسبقاً.'],
  [
    /INVALID_PAYMENT_STATE|UNPAID_OR_CANCELLED|CANNOT_PAY/i,
    422,
    'INVALID_STATE',
    'لا يمكن تسجيل الدفع لحالة الموعد الحالية.',
  ],
  [/LICENSE_EXISTS|DUPLICATE_LICENSE/i, 409, 'DUPLICATE_LICENSE', 'رقم الترخيص مسجل مسبقاً.'],
  [/EMAIL_EXISTS|DUPLICATE_EMAIL/i, 409, 'DUPLICATE_EMAIL', 'البريد الإلكتروني مسجل مسبقاً.'],
  [/FORBIDDEN|NOT_AUTHORIZED/i, 403, 'FORBIDDEN', 'غير مصرح لك بتنفيذ هذا الإجراء.'],
  [/NOT_FOUND/i, 404, 'NOT_FOUND', 'السجل المطلوب غير موجود.'],
];

export function translatePostgresError(
  err: PostgresErrorLike | null | undefined,
  fallbackMessage = 'تعذر إتمام العملية الآن. يرجى المحاولة لاحقاً.',
): TranslatedDomainError {
  const code = err?.code ?? '';
  const message = err?.message ?? '';

  for (const [pattern, status, mappedCode, arabicMessage] of KNOWN_BUSINESS_MESSAGES) {
    if (pattern.test(message)) {
      return { status, code: mappedCode, error: arabicMessage };
    }
  }

  switch (code) {
    case '23505':
      return { status: 409, code: 'CONFLICT', error: 'هذه البيانات مسجلة مسبقاً.' };
    case '42501':
      return { status: 403, code: 'FORBIDDEN', error: 'غير مصرح لك بتنفيذ هذا الإجراء.' };
    case '23503':
      return { status: 422, code: 'INVALID_REFERENCE', error: 'أحد المعرفات المرجعية غير صالح.' };
    case '23514':
    case '22023':
    case '22P02':
      return { status: 422, code: 'INVALID_INPUT', error: 'القيم المدخلة غير صالحة.' };
    case 'P0008':
    case 'P0001':
      return { status: 422, code: 'VALIDATION_ERROR', error: fallbackMessage };
    default:
      return { status: 500, code: 'DB_ERROR', error: fallbackMessage };
  }
}
