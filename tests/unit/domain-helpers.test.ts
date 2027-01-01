import { describe, it, expect } from 'vitest';
import {
  CURRENCY_CODE,
  CURRENCY_LABEL_AR,
  CURRENCY_SYMBOL,
  EMERGENCY_NUMBER,
  LOCALE_AR,
  CLINIC_TIMEZONE,
  normalizeArabicDigits,
  normalizeArabic,
  formatFeeUsd,
  formatFeeShort,
  formatDoctorCount,
  formatYearsExperience,
  isValidCalendarDate,
  formatDateTimeAr,
  formatDateAr,
} from '@/lib/domain/locale';
import { escapeCsvCell, buildSafeCsv, sanitizeCsvFilename } from '@/lib/domain/csv';
import { resolveDoctorImagePath } from '@/lib/domain/doctor-images';
import { translatePostgresError } from '@/lib/domain/postgres-errors';

describe('Domain Helpers', () => {
  describe('locale & formatting', () => {
    it('exports canonical Syria / USD configuration', () => {
      expect(CURRENCY_CODE).toBe('USD');
      expect(CURRENCY_SYMBOL).toBe('$');
      expect(CURRENCY_LABEL_AR).toBe('دولار');
      expect(EMERGENCY_NUMBER).toBe('110');
      expect(LOCALE_AR).toBe('ar-SY');
      expect(CLINIC_TIMEZONE).toBe('Asia/Damascus');
    });

    it('normalizes Arabic-Indic and extended digits and Arabic letters', () => {
      expect(normalizeArabicDigits('٠٩٩١٢٣٤٥٦٧')).toBe('0991234567');
      expect(normalizeArabicDigits('۰۱۲۳')).toBe('0123');
      expect(normalizeArabic('أَحْمَدُ  آلـــقاضي ة ى')).toBe('احمد القاضي ه ي');
    });

    it('formats USD fees safely without NaN or negatives', () => {
      expect(formatFeeUsd(25)).toBe('25 دولار');
      expect(formatFeeUsd(-5)).toBe('0 دولار');
      expect(formatFeeUsd(Number.NaN)).toBe('0 دولار');
      expect(formatFeeShort(1250.5)).toBe('$1,250.5');
      expect(formatFeeShort(-1)).toBe('$0');
    });

    it('formats Arabic plural rules for doctors and experience', () => {
      expect(formatDoctorCount(0)).toBe('لا يوجد أطباء');
      expect(formatDoctorCount(1)).toBe('طبيب واحد');
      expect(formatDoctorCount(2)).toBe('طبيبان');
      expect(formatDoctorCount(6)).toBe('6 أطباء');
      expect(formatDoctorCount(12)).toBe('12 طبيباً');

      expect(formatYearsExperience(0)).toBe('أقل من سنة خبرة');
      expect(formatYearsExperience(1)).toBe('سنة خبرة واحدة');
      expect(formatYearsExperience(2)).toBe('سنتا خبرة');
      expect(formatYearsExperience(7)).toBe('7 سنوات خبرة');
      expect(formatYearsExperience(15)).toBe('15 سنة خبرة');
    });

    it('validates strict calendar dates including leap years', () => {
      expect(isValidCalendarDate('2024-02-29')).toBe(true);
      expect(isValidCalendarDate('2027-02-29')).toBe(false);
      expect(isValidCalendarDate('2027-02-31')).toBe(false);
      expect(isValidCalendarDate('2027-13-01')).toBe(false);
      expect(isValidCalendarDate('2027-01-15')).toBe(true);
      expect(isValidCalendarDate('15-01-2027')).toBe(false);
    });

    it('formats dates cleanly and returns empty string for invalid dates', () => {
      expect(formatDateAr('invalid')).toBe('');
      expect(formatDateTimeAr('invalid')).toBe('');
      expect(formatDateAr('2027-01-15T10:00:00Z').length).toBeGreaterThan(0);
      expect(formatDateTimeAr(new Date('2027-01-15T10:00:00Z')).length).toBeGreaterThan(0);
    });
  });

  describe('CSV formula-injection defense', () => {
    it('neutralizes formula prefixes and quotes special characters', () => {
      expect(escapeCsvCell('=SUM(A1:A2)')).toBe('"\'=SUM(A1:A2)"');
      expect(escapeCsvCell('+1+1')).toBe('"\'+1+1"');
      expect(escapeCsvCell('-cmd')).toBe('"\'-cmd"');
      expect(escapeCsvCell('@evil')).toBe('"\'@evil"');
      expect(escapeCsvCell('a, "b"')).toBe('"a, ""b"""');
      expect(escapeCsvCell(null)).toBe('');
    });

    it('builds UTF-8 BOM CRLF CSV and sanitizes filenames', () => {
      const csv = buildSafeCsv(['الاسم', 'القيمة'], [['=cmd', 25]]);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain('\r\n');
      expect(csv).toContain('"\'=cmd"');

      expect(sanitizeCsvFilename('../../report:2027')).toBe('report-2027.csv');
      expect(sanitizeCsvFilename('clinicbook-report.csv')).toBe('clinicbook-report.csv');
      expect(sanitizeCsvFilename('///')).toBe('export.csv');
    });
  });

  describe('doctor image path resolver', () => {
    it('maps legacy jpg filenames to clean webp and rejects traversal', () => {
      expect(resolveDoctorImagePath('doctor-3.jpg')).toBe('/images/doctor-3.webp');
      expect(resolveDoctorImagePath('/images/doctor-4.jpg')).toBe('/images/doctor-4.webp');
      expect(resolveDoctorImagePath('doctor-hala.webp')).toBe('/images/doctor-hala.webp');
      expect(resolveDoctorImagePath('../etc/passwd')).toBeNull();
      expect(resolveDoctorImagePath('https://evil.test/x.png')).toBeNull();
      expect(resolveDoctorImagePath('foo\\bar.png')).toBeNull();
      expect(resolveDoctorImagePath(null)).toBeNull();
    });
  });

  describe('postgres error translator', () => {
    it('translates known domain errors and SQLSTATE codes without leaking raw messages', () => {
      expect(translatePostgresError({ message: 'CLINIC_LIMIT_REACHED' })).toMatchObject({
        status: 422,
        code: 'LIMIT_REACHED',
      });
      expect(translatePostgresError({ message: 'INVALID_PAYMENT_STATE' })).toMatchObject({
        status: 422,
        code: 'INVALID_STATE',
      });
      expect(translatePostgresError({ message: 'INVALID_CITY' })).toMatchObject({
        status: 422,
        code: 'INVALID_CITY',
      });
      expect(translatePostgresError({ code: '23505', message: 'secret detail' })).toMatchObject({
        status: 409,
        code: 'CONFLICT',
      });
      expect(translatePostgresError({ code: '42501', message: 'secret' })).toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });
      expect(translatePostgresError({ code: '22P02', message: 'bad uuid' })).toMatchObject({
        status: 422,
        code: 'INVALID_INPUT',
      });
      const fallback = translatePostgresError(
        { code: 'XX000', message: 'internal stack trace' },
        'تعذر الإجراء',
      );
      expect(fallback).toEqual({ status: 500, code: 'DB_ERROR', error: 'تعذر الإجراء' });
      expect(fallback.error).not.toContain('stack trace');
    });
  });
});
