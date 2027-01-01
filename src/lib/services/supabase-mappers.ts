import type { Doctor, Appointment, Status, MedicalRecord, Role, User } from '../types';
import type { Organization } from './booking-service';
import type {
  PublicDoctorDirectoryRow,
  TenantDoctorDirectoryRow,
  TenantAppointmentRpcRow,
  TenantTeamMemberRpcRow,
  TenantBillingRequestRpcRow,
  PublicReviewRpcRow,
} from '../supabase/database.types';
import { resolveDoctorImagePath } from '../domain/doctor-images';

export interface RawAvailability {
  id: string;
  doctor_id: string;
  clinic_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_duration_minutes: number;
}

export interface RawReference {
  id: string;
  name_ar: string;
  name_en: string;
}

export interface RawAppointment {
  id: string;
  patient_id: string;
  doctor_id: string;
  clinic_id: string;
  organization_id: string;
  start_at: string;
  end_at: string;
  status: Status;
  visit_type: string;
  payment_status: string;
  fee_amount?: number | null;
  expires_at: string | null;
  cancel_reason: string | null;
  created_at: string;
}

export interface RawMedicalRecord {
  appointment_id: string;
  diagnosis: string;
  chief_complaint?: string | null;
  doctor_notes?: string | null;
  prescription_items?: MedicalRecord['medications'] | null;
  follow_up_recommended_date?: string | null;
  is_visible_to_patient?: boolean | null;
}

export interface RawNotification {
  id: string;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
}

export interface RawOrgSubscription {
  tier?: string;
  status?: string;
  current_period_end?: string;
}

export interface RawOrgClinic {
  id: string;
  name: string;
  district: string;
  address: string;
  phone: string;
  timezone: string;
  cancel_window_hours: number;
  min_lead_minutes: number;
}

export interface RawBranchRow {
  id: string;
  organization_id: string;
  name: string;
  district: string;
  phone: string;
  cities?: { name_ar?: string } | Array<{ name_ar?: string }> | null;
}

export function toArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function mapDoctorRow(
  d: PublicDoctorDirectoryRow | TenantDoctorDirectoryRow,
  verifiedOverride?: boolean,
): Doctor {
  const verified =
    verifiedOverride ?? ('verification_status' in d ? d.verification_status === 'approved' : true);
  return {
    id: d.id,
    name: d.full_name || 'طبيب معتمد',
    specialty: d.specialty_name ?? 'الطب العام',
    organizationId: d.organization_id || d.id,
    clinicId: d.clinic_id ?? '',
    clinic: d.clinic_name ?? 'العيادة الطبية',
    city: d.city_name ?? 'دمشق',
    district: d.district ?? 'وسط المدينة',
    fee:
      d.consultation_fee === null || d.consultation_fee === undefined
        ? 0
        : Number(d.consultation_fee),
    followUpFee:
      d.follow_up_fee === null || d.follow_up_fee === undefined ? 0 : Number(d.follow_up_fee),
    rating: d.rating_avg === null || d.rating_avg === undefined ? 0 : Number(d.rating_avg),
    reviews:
      d.reviews_count === null || d.reviews_count === undefined ? 0 : Number(d.reviews_count),
    experience:
      d.years_of_experience === null || d.years_of_experience === undefined
        ? 0
        : Number(d.years_of_experience),
    bio: d.bio_ar ?? '',
    color: '#e1eeeb',
    image: resolveDoctorImagePath(d.avatar_url) ?? '/images/doctor-1.jpg',
    verified,
    license: d.license_number ?? '',
    bookingHorizonDays:
      d.booking_horizon_days === null || d.booking_horizon_days === undefined
        ? undefined
        : Number(d.booking_horizon_days),
    cancelHours: Number(d.cancel_window_hours ?? 2),
  };
}

export function mapOrganizationRow(orgRow: {
  id: string;
  name: string;
  tax_or_license_number?: string | null;
  verification_status?: string | null;
  subscriptions?: unknown;
  clinics?: unknown;
}): Organization {
  const subs = toArray<RawOrgSubscription>(orgRow.subscriptions);
  const cls = toArray<RawOrgClinic>(orgRow.clinics);
  const sub = subs[0];
  const cl = cls[0];
  return {
    id: orgRow.id,
    name: orgRow.name,
    city: '',
    district: cl?.district ?? '',
    phone: cl?.phone ?? '',
    license: orgRow.tax_or_license_number ?? '',
    tier: (sub?.tier as 'solo_starter' | 'clinic_pro' | 'enterprise') ?? 'solo_starter',
    status: (orgRow.verification_status as 'approved' | 'pending' | 'rejected') ?? 'pending',
    subscriptionStatus:
      (sub?.status as 'active' | 'trialing' | 'past_due' | 'canceled') ?? 'canceled',
    periodEnd: sub?.current_period_end ?? new Date(0).toISOString(),
    cancelHours: cl?.cancel_window_hours ?? 2,
    leadMinutes: cl?.min_lead_minutes ?? 60,
    pendingHours: 12,
    expiryMinutes: 60,
    timezone: cl?.timezone ?? 'Asia/Damascus',
  };
}

export function mapBranchRow(b: RawBranchRow) {
  const cityName = Array.isArray(b.cities) ? b.cities[0]?.name_ar : b.cities?.name_ar;
  return {
    id: b.id,
    organizationId: b.organization_id,
    name: b.name,
    city: cityName ?? 'دمشق',
    district: b.district,
    phone: b.phone,
  };
}

export function mapTeamMemberRow(m: TenantTeamMemberRpcRow, organizationId?: string): User {
  return {
    id: m.id,
    name: m.full_name || 'عضو الفريق',
    email: m.email || '',
    role: (m.member_role === 'owner' ? 'clinic_owner' : m.member_role) as Role,
    organizationId,
    clinicId: m.clinic_id ?? undefined,
  };
}

export function mapBillingRequestRow(r: TenantBillingRequestRpcRow) {
  return {
    id: r.id,
    tier: r.tier,
    status: r.status,
    createdAt: r.created_at,
  };
}

export function mapReviewRow(rv: PublicReviewRpcRow) {
  return {
    appointmentId: rv.appointment_id,
    doctorId: rv.doctor_id,
    rating: rv.rating,
    comment: rv.comment ?? '',
    name: rv.display_name || 'مريض',
  };
}

export function mapPatientAppointmentRow(
  a: RawAppointment,
  patientName: string,
  doctors: Doctor[],
): Appointment {
  const doc = doctors.find((d) => d.id === a.doctor_id);
  return {
    id: a.id,
    organizationId: a.organization_id || a.clinic_id,
    clinicId: a.clinic_id,
    doctorId: a.doctor_id,
    patientId: a.patient_id,
    patientName,
    phone: '',
    start: a.start_at,
    end: a.end_at,
    status: a.status,
    visitType: a.visit_type,
    source: 'patient_portal',
    fee:
      a.fee_amount !== null && a.fee_amount !== undefined ? Number(a.fee_amount) : (doc?.fee ?? 0),
    payment: (a.payment_status as 'unpaid' | 'paid_cash' | 'paid_online' | 'refunded') || 'unpaid',
    expiresAt: a.expires_at ?? undefined,
    reason: a.cancel_reason ?? undefined,
    createdAt: a.created_at,
  };
}

export function mapTenantAppointmentRow(
  a: TenantAppointmentRpcRow,
  doctors: Doctor[],
): Appointment {
  const doc = doctors.find((d) => d.id === a.doctor_id);
  return {
    id: a.id,
    organizationId: a.organization_id,
    clinicId: a.clinic_id,
    doctorId: a.doctor_id,
    patientId: a.patient_id ?? undefined,
    patientName: a.patient_name || 'مريض',
    phone: a.patient_phone || '',
    start: a.start_at,
    end: a.end_at,
    status: a.status,
    visitType: a.visit_type,
    source: a.booking_source || 'reception_desk',
    fee:
      a.fee_amount !== null && a.fee_amount !== undefined ? Number(a.fee_amount) : (doc?.fee ?? 0),
    payment: (a.payment_status as 'unpaid' | 'paid_cash' | 'paid_online' | 'refunded') || 'unpaid',
    expiresAt: a.expires_at ?? undefined,
    reason: a.cancel_reason ?? undefined,
    createdAt: a.created_at,
  };
}

export function mapMedicalRecordRow(r: RawMedicalRecord): MedicalRecord {
  return {
    appointmentId: r.appointment_id,
    diagnosis: r.diagnosis,
    complaint: r.chief_complaint ?? '',
    notes: r.doctor_notes ?? '',
    medications: r.prescription_items ?? [],
    followUp: r.follow_up_recommended_date ?? '',
    visible: r.is_visible_to_patient ?? true,
  };
}

export function mapNotificationRow(n: RawNotification) {
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    read: n.is_read,
    createdAt: n.created_at,
  };
}
