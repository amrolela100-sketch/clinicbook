import { z } from 'zod';
import { isValidCalendarDate } from './domain/locale';

/**
 * Payload schemas for the `/api/actions` endpoint.
 *
 * Two backends execute the same actions: the SQLite demo path in
 * `src/lib/services/demo-actions-service.ts` and the Supabase path in
 * `src/lib/services/supabase-actions-service.ts`. One definition per action,
 * imported by both, prevents schema drift across backends.
 */
const text = z.string().trim().min(2).max(150);
const normalizedEmail = z.string().trim().toLowerCase().email().max(254);
const safeFee = z.number().finite().min(0).max(1_000_000);

export const transitionSchema = z.object({
  id: text,
  status: z.enum(['confirmed', 'rejected', 'cancelled', 'checked_in', 'completed', 'no_show']),
  reason: z.string().max(500).default(''),
});

export const paymentSchema = z.object({ id: text });

export const medicalSchema = z.object({
  appointmentId: text,
  diagnosis: text,
  complaint: z.string().max(1000).default(''),
  notes: z.string().max(3000).default(''),
  medications: z
    .array(
      z.object({
        id: z.string().optional(),
        name: text,
        dose: text,
        frequency: text,
        duration: text,
      }),
    )
    .max(20)
    .default([]),
  followUp: z
    .string()
    .trim()
    .default('')
    .refine((v) => v === '' || isValidCalendarDate(v), 'تاريخ المتابعة غير صالح'),
  visible: z.boolean().default(true),
});

export const scheduleSchema = z.object({
  doctorId: text,
  // A branch id. Kept as a plain string because the demo backend uses its own
  // identifiers; the Supabase path requires it and the database casts it to uuid.
  clinicId: z.string().optional(),
  shifts: z
    .array(
      z.object({
        day: z.number().int().min(0).max(6),
        start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        duration: z.union([
          z.literal(10),
          z.literal(15),
          z.literal(20),
          z.literal(30),
          z.literal(45),
          z.literal(60),
        ]),
        active: z.boolean(),
      }),
    )
    .max(21),
});

export const exceptionSchema = z.object({
  doctorId: text,
  start: z.string().datetime(),
  end: z.string().datetime(),
  reason: text,
});

export const teamSchema = z.object({
  name: text,
  email: normalizedEmail,
  role: z.enum(['doctor', 'receptionist']),
  specialty: text,
  fee: safeFee,
  license: z.string().max(100).default(''),
  clinicId: z.string().optional(),
});

export const branchSchema = z.object({
  name: text,
  city: text,
  district: text,
  phone: z.string().min(7).max(25),
});

export const doctorFeeSchema = z.object({
  id: text,
  fee: safeFee,
  followUpFee: safeFee,
});

export const settingsSchema = z.object({
  name: text,
  phone: z.string().min(7).max(25),
  address: z.string().max(300),
  cancelHours: z.number().int().min(0).max(72),
  leadMinutes: z.number().int().min(15).max(1440),
  autoConfirm: z.boolean(),
});

export const reviewSchema = z.object({
  appointmentId: text,
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(1000),
});

export const notificationSchema = z.object({ id: text });

export const billingRequestSchema = z.object({
  tier: z.enum(['solo_starter', 'clinic_pro', 'enterprise']),
});

export const verifySchema = z.object({
  id: text,
  // pending is the revoke path: an approved organization goes back to review.
  status: z.enum(['approved', 'rejected', 'pending']),
  reason: z.string().max(500).default(''),
});

export const subscriptionSchema = z.object({
  id: text,
  tier: z.enum(['solo_starter', 'clinic_pro', 'enterprise']),
});

export const referenceSchema = z.object({ name: text, type: z.enum(['city', 'specialty']) });

/**
 * Clinic onboarding. Both backends accept the same tiers: a clinic owner who
 * picks Clinic Pro must be able to onboard on the live site, not only in the
 * demo. `enterprise` is deliberately absent - it is sold by the team, not
 * self-served.
 */
const onboardingFields = {
  name: text,
  city: text,
  district: text,
  phone: z.string().min(7).max(25),
  doctorName: text,
  email: normalizedEmail,
  license: text,
  specialty: z.string().trim().min(2).max(60).optional(),
  address: z.string().trim().min(2).max(200).optional(),
};

export const onboardingSchema = z.object({
  ...onboardingFields,
  tier: z.enum(['solo_starter', 'clinic_pro']),
});
