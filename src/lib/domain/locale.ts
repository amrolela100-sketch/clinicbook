/**
 * Single source of truth for locale, currency, emergency contact,
 * Arabic text normalization, and strict calendar date validation.
 */

export const CURRENCY_CODE = 'USD' as const;
export const CURRENCY_SYMBOL = '$' as const;
export const CURRENCY_LABEL_AR = 'دولار' as const;
export const EMERGENCY_NUMBER = '110' as const;
export const LOCALE_AR = 'ar-SY' as const;
export const CLINIC_TIMEZONE = 'Asia/Damascus' as const;

const ARABIC_DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669]/g;
const EXTENDED_ARABIC_DIGITS = /[\u06F0-\u06F9]/g;

export function normalizeArabicDigits(input: string): string {
  return input
    .replace(ARABIC_INDIC_DIGITS, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_DIGITS, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

export function normalizeArabic(input: string): string {
  return normalizeArabicDigits(input)
    .normalize('NFKC')
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\u0640/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function formatFeeUsd(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `${safe.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${CURRENCY_LABEL_AR}`;
}

export function formatFeeShort(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `${CURRENCY_SYMBOL}${safe.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

export function formatDoctorCount(count: number): string {
  const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (n === 0) return 'لا يوجد أطباء';
  if (n === 1) return 'طبيب واحد';
  if (n === 2) return 'طبيبان';
  if (n >= 3 && n <= 10) return `${n} أطباء`;
  return `${n} طبيباً`;
}

export function formatYearsExperience(years: number): string {
  const n = Math.max(0, Math.floor(Number.isFinite(years) ? years : 0));
  if (n === 0) return 'أقل من سنة خبرة';
  if (n === 1) return 'سنة خبرة واحدة';
  if (n === 2) return 'سنتا خبرة';
  if (n >= 3 && n <= 10) return `${n} سنوات خبرة`;
  return `${n} سنة خبرة`;
}

/**
 * Validates a strict YYYY-MM-DD calendar date (rejects impossible dates like 2027-02-31).
 */
export function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function formatDateTimeAr(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(LOCALE_AR, {
    timeZone: CLINIC_TIMEZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatDateAr(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(LOCALE_AR, {
    timeZone: CLINIC_TIMEZONE,
    dateStyle: 'medium',
  }).format(date);
}
