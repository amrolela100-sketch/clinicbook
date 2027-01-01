import 'server-only';
import { createSupabaseServer } from '../supabase/server';
import { currentUser } from '../auth/session';
import type { AppData } from '@/components/app-provider';
import type { Doctor, Appointment, MedicalRecord, Shift, User } from '../types';
import type { Organization } from './booking-service';
import type {
  PublicDoctorDirectoryRow,
  TenantDoctorDirectoryRow,
  TenantAppointmentRpcRow,
  TenantTeamMemberRpcRow,
  TenantBillingRequestRpcRow,
  PublicReviewRpcRow,
  SuperAdminDashboardSnapshot,
} from '../supabase/database.types';
import {
  mapBillingRequestRow,
  mapBranchRow,
  mapDoctorRow,
  mapMedicalRecordRow,
  mapNotificationRow,
  mapOrganizationRow,
  mapPatientAppointmentRow,
  mapReviewRow,
  mapTeamMemberRow,
  mapTenantAppointmentRow,
  toArray,
  type RawAppointment,
  type RawAvailability,
  type RawBranchRow,
  type RawMedicalRecord,
  type RawNotification,
  type RawReference,
} from './supabase-mappers';

const DEFAULT_ROW_LIMIT = 500;
const NOTIFICATIONS_LIMIT = 100;

export async function fetchSupabaseAppData(preResolvedUser?: User | null): Promise<AppData> {
  const client = await createSupabaseServer();
  const user = preResolvedUser !== undefined ? preResolvedUser : await currentUser();

  // 1. Execute independent public & directory reads in parallel
  const [
    { data: rawRpcDoctors, error: rpcDocsError },
    { data: rawCities, error: citiesError },
    { data: rawSpecialties, error: specialtiesError },
    { data: rawAvailability, error: availabilityError },
    { data: rawRpcReviews, error: reviewsError },
  ] = await Promise.all([
    client.rpc('public_doctor_directory'),
    client.from('cities').select('id, name_ar, name_en').limit(200),
    client.from('specialties').select('id, name_ar, name_en').limit(200),
    client
      .from('availability')
      .select('id, doctor_id, clinic_id, day_of_week, start_time, end_time, slot_duration_minutes')
      .limit(DEFAULT_ROW_LIMIT),
    client.rpc('public_reviews'),
  ]);

  const publicReadError = [
    rpcDocsError,
    citiesError,
    specialtiesError,
    availabilityError,
    reviewsError,
  ].find(Boolean);
  if (publicReadError) {
    throw new Error(`PUBLIC_DATA_UNAVAILABLE: ${publicReadError.message || 'unknown read error'}`);
  }

  const doctorMap = new Map<string, Doctor>();
  for (const d of toArray<PublicDoctorDirectoryRow>(rawRpcDoctors)) {
    doctorMap.set(d.id, mapDoctorRow(d, true));
  }

  const typedCities = toArray<RawReference>(rawCities);
  const typedSpecialties = toArray<RawReference>(rawSpecialties);

  const references = [
    ...typedCities.map((c) => ({ id: c.id, name: c.name_ar, type: 'city' })),
    ...typedSpecialties.map((s) => ({ id: s.id, name: s.name_ar, type: 'specialty' })),
  ];

  const schedules: Record<string, Shift[]> = {};
  for (const a of toArray<RawAvailability>(rawAvailability)) {
    const docId = a.doctor_id;
    if (!docId) continue;
    if (!schedules[docId]) schedules[docId] = [];
    schedules[docId].push({
      day: a.day_of_week,
      start: a.start_time.slice(0, 5),
      end: a.end_time.slice(0, 5),
      duration: a.slot_duration_minutes,
      active: true,
    });
  }

  const reviews = toArray<PublicReviewRpcRow>(rawRpcReviews).map(mapReviewRow);

  // 2. Organization & Staff Scoped Queries (parallelized, strictly zero service-role)
  let organization: Organization | null = null;
  let team: User[] = [];
  let branches: ReturnType<typeof mapBranchRow>[] = [];
  let exceptions: {
    id: string;
    doctorId: string;
    start: string;
    end: string;
    reason: string;
    affected: number;
  }[] = [];
  let billingRequests: ReturnType<typeof mapBillingRequestRow>[] = [];

  if (user?.organizationId) {
    const [
      { data: orgRow, error: organizationError },
      { data: rawBranches, error: branchesError },
      { data: rawTeamMembers, error: teamRpcError },
      { data: rawTenantDoctors, error: tenantDocsError },
      { data: rawBillingRequests, error: billingRpcError },
      { data: rawEx, error: exceptionsError },
    ] = await Promise.all([
      client
        .from('organizations')
        .select(
          'id, name, slug, tax_or_license_number, verification_status, is_active, subscriptions(tier, status, current_period_end), clinics(id, name, district, address, phone, timezone, cancel_window_hours, min_lead_minutes)',
        )
        .eq('id', user.organizationId)
        .maybeSingle(),
      client
        .from('clinics')
        .select('id, organization_id, name, district, phone, cities(name_ar)')
        .eq('organization_id', user.organizationId)
        .limit(100),
      client.rpc('team_directory', { p_org: user.organizationId }),
      client.rpc('tenant_doctors_directory', { p_org: user.organizationId }),
      client.rpc('tenant_billing_requests', { p_org: user.organizationId }),
      client
        .from('availability_exceptions')
        .select('id, doctor_id, start_at, end_at, reason')
        .order('start_at', { ascending: false })
        .limit(DEFAULT_ROW_LIMIT),
    ]);

    const tenantDirectoryError = [
      organizationError,
      branchesError,
      teamRpcError,
      tenantDocsError,
      billingRpcError,
      exceptionsError,
    ].find(Boolean);
    if (tenantDirectoryError) {
      throw new Error(
        `TENANT_DATA_UNAVAILABLE: ${tenantDirectoryError.message || 'unknown read error'}`,
      );
    }

    if (rawTenantDoctors) {
      for (const td of toArray<TenantDoctorDirectoryRow>(rawTenantDoctors)) {
        doctorMap.set(td.id, mapDoctorRow(td));
      }
    }

    if (orgRow) {
      organization = mapOrganizationRow(orgRow as Parameters<typeof mapOrganizationRow>[0]);
    }

    branches = toArray<RawBranchRow>(rawBranches).map(mapBranchRow);

    if (organization && branches[0]?.city) {
      organization.city = branches[0].city;
    }

    if (rawTeamMembers) {
      team = toArray<TenantTeamMemberRpcRow>(rawTeamMembers).map((m) =>
        mapTeamMemberRow(m, user.organizationId),
      );
    }

    if (rawBillingRequests) {
      billingRequests =
        toArray<TenantBillingRequestRpcRow>(rawBillingRequests).map(mapBillingRequestRow);
    }

    if (rawEx) {
      exceptions = rawEx.map((e) => ({
        id: e.id,
        doctorId: e.doctor_id,
        start: e.start_at,
        end: e.end_at,
        reason: e.reason,
        affected: 0,
      }));
    }
  }

  const doctors: Doctor[] = Array.from(doctorMap.values()).map((d) => {
    if (organization && d.organizationId === organization.id) {
      const horizon =
        (d.bookingHorizonDays ?? 0) > 0
          ? (d.bookingHorizonDays ?? 30)
          : organization.tier === 'enterprise'
            ? 180
            : organization.tier === 'clinic_pro'
              ? 90
              : 30;
      return {
        ...d,
        bookingHorizonDays: horizon,
        cancelHours: organization.cancelHours ?? 2,
      };
    }
    return d;
  });

  // 3. Appointments, Clinical Records, Notifications & Super-Admin Governance Console
  let appointments: Appointment[] = [];
  let records: MedicalRecord[] = [];
  let notifications: ReturnType<typeof mapNotificationRow>[] = [];
  let admin: AppData['admin'] = null;

  if (user) {
    const notificationsPromise = client
      .from('notifications')
      .select('id, title, body, is_read, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(NOTIFICATIONS_LIMIT);

    // Solo clinic owners are also the attending doctor on their own encounters.
    const recordsPromise =
      user.role === 'patient'
        ? client
            .from('medical_records')
            .select(
              'appointment_id, diagnosis, chief_complaint, doctor_notes, prescription_items, follow_up_recommended_date, is_visible_to_patient',
            )
            .eq('patient_id', user.id)
            .eq('is_visible_to_patient', true)
            .order('created_at', { ascending: false })
            .limit(DEFAULT_ROW_LIMIT)
        : user.role === 'doctor' || (user.role === 'clinic_owner' && doctorMap.has(user.id))
          ? client
              .from('medical_records')
              .select(
                'appointment_id, diagnosis, chief_complaint, doctor_notes, prescription_items, follow_up_recommended_date, is_visible_to_patient',
              )
              .eq('doctor_id', user.id)
              .order('created_at', { ascending: false })
              .limit(DEFAULT_ROW_LIMIT)
          : Promise.resolve({ data: null, error: null });

    const adminPromise =
      user.role === 'super_admin'
        ? client.rpc('super_admin_dashboard_data')
        : Promise.resolve({ data: null, error: null });

    if (user.role === 'patient') {
      const [
        { data: rawPatientAppts, error: patientAppointmentsError },
        { data: rawMed, error: recordsError },
        { data: rawNotifs, error: notificationsError },
      ] = await Promise.all([
        client
          .from('appointments')
          .select(
            'id, patient_id, doctor_id, clinic_id, organization_id, start_at, end_at, status, visit_type, payment_status, fee_amount, expires_at, cancel_reason, created_at',
          )
          .eq('patient_id', user.id)
          .order('start_at', { ascending: false })
          .limit(DEFAULT_ROW_LIMIT),
        recordsPromise,
        notificationsPromise,
      ]);

      const patientReadError = [patientAppointmentsError, recordsError, notificationsError].find(
        Boolean,
      );
      if (patientReadError) {
        throw new Error(
          `PATIENT_DATA_UNAVAILABLE: ${patientReadError.message || 'unknown read error'}`,
        );
      }

      appointments = toArray<RawAppointment>(rawPatientAppts).map((a) =>
        mapPatientAppointmentRow(a, user.name, doctors),
      );

      if (rawMed) {
        records = toArray<RawMedicalRecord>(rawMed).map(mapMedicalRecordRow);
      }

      if (rawNotifs) {
        notifications = toArray<RawNotification>(rawNotifs).map(mapNotificationRow);
      }
    } else if (user.organizationId) {
      const [
        { data: rawTenantAppts, error: tenantErr },
        { data: rawMed, error: recordsError },
        { data: rawNotifs, error: notificationsError },
      ] = await Promise.all([
        client.rpc('get_tenant_appointments', { p_org: user.organizationId }),
        recordsPromise,
        notificationsPromise,
      ]);

      const tenantClinicalReadError = [recordsError, notificationsError].find(Boolean);
      if (tenantClinicalReadError) {
        throw new Error(
          `TENANT_CLINICAL_DATA_UNAVAILABLE: ${tenantClinicalReadError.message || 'unknown read error'}`,
        );
      }

      // Never silently mask authorization failures behind a direct table fallback.
      if (tenantErr?.code === '42501') {
        throw new Error(`TENANT_APPOINTMENTS_FORBIDDEN: ${tenantErr.message || 'forbidden'}`);
      }

      if (!tenantErr && rawTenantAppts) {
        appointments = toArray<TenantAppointmentRpcRow>(rawTenantAppts).map((a) =>
          mapTenantAppointmentRow(a, doctors),
        );
      } else {
        const { data: rawStaffDirect, error: directAppointmentsError } = await client
          .from('appointments')
          .select(
            'id, patient_id, doctor_id, clinic_id, organization_id, start_at, end_at, status, visit_type, payment_status, fee_amount, expires_at, cancel_reason, created_at',
          )
          .order('start_at', { ascending: false })
          .limit(DEFAULT_ROW_LIMIT);

        if (directAppointmentsError) {
          throw new Error(
            `TENANT_APPOINTMENTS_UNAVAILABLE: ${tenantErr?.message || directAppointmentsError.message || 'unknown read error'}`,
          );
        }

        appointments = toArray<RawAppointment>(rawStaffDirect).map((a) => {
          const doc = doctors.find((d) => d.id === a.doctor_id);
          return {
            id: a.id,
            organizationId: a.organization_id || a.clinic_id,
            clinicId: a.clinic_id,
            doctorId: a.doctor_id,
            patientId: a.patient_id,
            patientName: 'مريض',
            phone: '',
            start: a.start_at,
            end: a.end_at,
            status: a.status,
            visitType: a.visit_type,
            source: 'reception_desk',
            fee:
              a.fee_amount !== null && a.fee_amount !== undefined
                ? Number(a.fee_amount)
                : (doc?.fee ?? 0),
            payment:
              (a.payment_status as 'unpaid' | 'paid_cash' | 'paid_online' | 'refunded') || 'unpaid',
            expiresAt: a.expires_at ?? undefined,
            reason: a.cancel_reason ?? undefined,
            createdAt: a.created_at,
          };
        });
      }

      if (rawMed) {
        records = toArray<RawMedicalRecord>(rawMed).map(mapMedicalRecordRow);
      }

      if (rawNotifs) {
        notifications = toArray<RawNotification>(rawNotifs).map(mapNotificationRow);
      }
    } else {
      const [{ data: rawNotifs, error: notificationsError }, { data: rawAdmin, error: adminErr }] =
        await Promise.all([notificationsPromise, adminPromise]);

      const platformReadError = [notificationsError, adminErr].find(Boolean);
      if (platformReadError) {
        throw new Error(
          `PLATFORM_DATA_UNAVAILABLE: ${platformReadError.message || 'unknown read error'}`,
        );
      }

      if (rawNotifs) {
        notifications = toArray<RawNotification>(rawNotifs).map(mapNotificationRow);
      }

      if (user.role === 'super_admin' && rawAdmin && typeof rawAdmin === 'object') {
        const snap = (Array.isArray(rawAdmin) ? rawAdmin[0] : rawAdmin) as
          Partial<SuperAdminDashboardSnapshot> | undefined;
        if (snap && (snap.organizations || snap.verifications || snap.audit)) {
          admin = {
            organizations: toArray<Organization>(snap.organizations),
            verifications: toArray(snap.verifications),
            references: toArray(snap.references).length ? toArray(snap.references) : references,
            audit: toArray(snap.audit),
          };
        }
      }
    }
  }

  return {
    user,
    doctors,
    appointments,
    records,
    organization,
    team,
    branches,
    references,
    notifications,
    schedules,
    exceptions,
    reviews,
    billingRequests,
    admin,
  };
}
