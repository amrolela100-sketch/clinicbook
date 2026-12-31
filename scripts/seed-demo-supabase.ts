/**
 * Seeds demo clinics, doctors, weekly availability and reviews into the
 * Supabase project this app is pointed at.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/seed-demo-supabase.ts
 *
 * Safe to run repeatedly: every row is found by its demo key before it is
 * written, so a second run updates instead of duplicating. It never reads or
 * writes rows it did not create. `scripts/teardown-demo-supabase.ts` removes
 * exactly what this script creates.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  DEMO_AVAILABILITY,
  DEMO_CLINICS,
  DEMO_EMAIL_DOMAIN,
  DEMO_LICENSE_PREFIX,
  DEMO_PASSWORD,
  DEMO_PATIENTS,
  DEMO_SLUG_PREFIX,
  DEMO_TZ,
  demoEmails,
  type SeedClinic,
  type SeedDoctor,
} from './demo-seed-data';

function admin(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function fail(label: string, error: { message: string } | null): void {
  if (error) throw new Error(`${label}: ${error.message}`);
}

/** Creates the auth login if it is missing, then makes sure the profile row has the right role. */
async function ensureUser(
  client: SupabaseClient,
  email: string,
  fullName: string,
  role: 'clinic_owner' | 'doctor' | 'patient',
): Promise<string> {
  const { data: existing, error: readError } = await client
    .from('users')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  fail(`read user ${email}`, readError);
  if (existing?.id) {
    const { error } = await client
      .from('users')
      .update({ full_name: fullName, role, status: 'active' })
      .eq('id', existing.id);
    fail(`update user ${email}`, error);
    return existing.id as string;
  }
  const { data, error } = await client.auth.admin.createUser({
    email,
    password: DEMO_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (error || !data.user) throw new Error(`create login ${email}: ${error?.message ?? 'no user'}`);
  // handle_new_user() already wrote the profile; it only needs the role.
  const { error: profileError } = await client
    .from('users')
    .update({ full_name: fullName, role, status: 'active' })
    .eq('id', data.user.id);
  fail(`set role for ${email}`, profileError);
  return data.user.id;
}

async function lookup(
  client: SupabaseClient,
  table: 'cities' | 'specialties',
  nameAr: string,
): Promise<string> {
  const { data, error } = await client.from(table).select('id, name_ar').eq('name_ar', nameAr);
  fail(`read ${table}`, error);
  const row = (data ?? [])[0];
  if (!row) throw new Error(`No ${table} row named "${nameAr}" in this project.`);
  return row.id as string;
}

async function seedClinic(
  client: SupabaseClient,
  clinic: SeedClinic,
  patientIds: string[],
): Promise<{ doctors: number; availability: number; reviews: number }> {
  const cityId = await lookup(client, 'cities', clinic.city);
  const ownerEmail = `${clinic.owner.handle}@${DEMO_EMAIL_DOMAIN}`;
  const ownerId = await ensureUser(client, ownerEmail, clinic.owner.fullName, 'clinic_owner');

  const orgRow = {
    name: clinic.organizationName,
    slug: clinic.slug,
    owner_id: ownerId,
    tax_or_license_number: `${DEMO_LICENSE_PREFIX}ORG-${clinic.slug.toUpperCase()}`,
    verification_status: 'approved' as const,
    is_active: true,
  };
  const { data: existingOrg, error: orgReadError } = await client
    .from('organizations')
    .select('id')
    .eq('slug', clinic.slug)
    .maybeSingle();
  fail(`read organization ${clinic.slug}`, orgReadError);

  let organizationId = existingOrg?.id as string | undefined;
  if (organizationId) {
    const { error } = await client.from('organizations').update(orgRow).eq('id', organizationId);
    fail(`update organization ${clinic.slug}`, error);
  } else {
    const { data, error } = await client.from('organizations').insert(orgRow).select('id').single();
    fail(`insert organization ${clinic.slug}`, error);
    organizationId = data?.id as string;
  }

  // A bookable organization: an active subscription whose period has not ended.
  const periodEnd = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const subscriptionRow = {
    organization_id: organizationId,
    tier: 'clinic_pro' as const,
    status: 'active' as const,
    max_doctors: 8,
    max_clinics: 2,
    booking_horizon_days: 30,
    current_period_start: new Date().toISOString(),
    current_period_end: periodEnd,
  };
  const { data: existingSub, error: subReadError } = await client
    .from('subscriptions')
    .select('id')
    .eq('organization_id', organizationId)
    .maybeSingle();
  fail(`read subscription ${clinic.slug}`, subReadError);
  if (existingSub?.id) {
    const { error } = await client
      .from('subscriptions')
      .update(subscriptionRow)
      .eq('id', existingSub.id);
    fail(`update subscription ${clinic.slug}`, error);
  } else {
    const { error } = await client.from('subscriptions').insert(subscriptionRow);
    fail(`insert subscription ${clinic.slug}`, error);
  }

  const clinicRow = {
    organization_id: organizationId,
    city_id: cityId,
    name: clinic.organizationName,
    slug: clinic.slug,
    district: clinic.district,
    address: clinic.address,
    phone: clinic.phone,
    timezone: DEMO_TZ,
    min_lead_minutes: 15,
    cancel_window_hours: 2,
    auto_confirm_bookings: true,
    is_active: true,
  };
  const { data: existingClinic, error: clinicReadError } = await client
    .from('clinics')
    .select('id')
    .eq('slug', clinic.slug)
    .maybeSingle();
  fail(`read clinic ${clinic.slug}`, clinicReadError);

  let clinicId = existingClinic?.id as string | undefined;
  if (clinicId) {
    const { error } = await client.from('clinics').update(clinicRow).eq('id', clinicId);
    fail(`update clinic ${clinic.slug}`, error);
  } else {
    const { data, error } = await client.from('clinics').insert(clinicRow).select('id').single();
    fail(`insert clinic ${clinic.slug}`, error);
    clinicId = data?.id as string;
  }

  await ensureMember(client, organizationId, clinicId, ownerId, 'owner');

  let availabilityRows = 0;
  let reviewRows = 0;
  for (const doctor of clinic.doctors) {
    reviewRows += await seedDoctor(client, clinic, organizationId, clinicId, doctor, patientIds);
    availabilityRows += DEMO_AVAILABILITY.length;
  }

  return { doctors: clinic.doctors.length, availability: availabilityRows, reviews: reviewRows };
}

async function ensureMember(
  client: SupabaseClient,
  organizationId: string,
  clinicId: string,
  userId: string,
  role: 'owner' | 'doctor',
): Promise<void> {
  const { data: existing, error: readError } = await client
    .from('organization_members')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  fail(`read membership ${userId}`, readError);
  const row = {
    organization_id: organizationId,
    clinic_id: clinicId,
    user_id: userId,
    member_role: role,
    is_active: true,
  };
  if (existing?.id) {
    const { error } = await client.from('organization_members').update(row).eq('id', existing.id);
    fail(`update membership ${userId}`, error);
    return;
  }
  const { error } = await client.from('organization_members').insert(row);
  fail(`insert membership ${userId}`, error);
}

/** Seeds one doctor plus their weekly availability and published reviews. */
async function seedDoctor(
  client: SupabaseClient,
  clinic: SeedClinic,
  organizationId: string,
  clinicId: string,
  doctor: SeedDoctor,
  patientIds: string[],
): Promise<number> {
  const email = `${doctor.handle}@${DEMO_EMAIL_DOMAIN}`;
  const doctorId = await ensureUser(client, email, doctor.fullName, 'doctor');
  const { error: avatarError } = await client
    .from('users')
    .update({ avatar_url: doctor.image })
    .eq('id', doctorId);
  fail(`set portrait for ${doctor.handle}`, avatarError);
  const specialtyId = await lookup(client, 'specialties', doctor.specialty);

  const doctorRow = {
    id: doctorId,
    organization_id: organizationId,
    specialty_id: specialtyId,
    license_number: doctor.license,
    title_ar: doctor.title,
    bio_ar: doctor.bio,
    years_of_experience: doctor.years,
    consultation_fee: doctor.fee,
    follow_up_fee: doctor.followUpFee,
    verification_status: 'approved' as const,
    is_listed_publicly: true,
  };
  const { error: doctorError } = await client
    .from('doctors')
    .upsert(doctorRow, { onConflict: 'id' });
  fail(`upsert doctor ${doctor.handle}`, doctorError);

  await ensureMember(client, organizationId, clinicId, doctorId, 'doctor');

  // Availability is fully owned by the seeder for these doctors, so it is replaced.
  const { error: clearError } = await client
    .from('availability')
    .delete()
    .eq('doctor_id', doctorId)
    .eq('clinic_id', clinicId);
  fail(`clear availability ${doctor.handle}`, clearError);
  const { error: availabilityError } = await client.from('availability').insert(
    DEMO_AVAILABILITY.map((block) => ({
      doctor_id: doctorId,
      clinic_id: clinicId,
      day_of_week: block.dayOfWeek,
      start_time: block.start,
      end_time: block.end,
      slot_duration_minutes: block.slotMinutes,
      is_active: true,
    })),
  );
  fail(`insert availability ${doctor.handle}`, availabilityError);

  // A review needs a completed appointment, so each one gets its own. The review
  // comment is the seed's own marker: if it is already there, this doctor's reviews
  // were seeded on an earlier run and nothing is added again.
  let created = 0;
  for (const [index, review] of doctor.reviews.entries()) {
    const { data: existing, error: existingError } = await client
      .from('reviews')
      .select('id')
      .eq('doctor_id', doctorId)
      .eq('comment', review.comment);
    fail(`read reviews for ${doctor.handle}`, existingError);
    if ((existing ?? []).length > 0) continue;

    const patientId = patientIds[index % patientIds.length];
    const startedAt = new Date(Date.now() - (index + 3) * 7 * 24 * 60 * 60 * 1000);
    startedAt.setUTCHours(9, 0, 0, 0);
    const endedAt = new Date(startedAt.getTime() + 20 * 60 * 1000);

    const { data: appointment, error: appointmentError } = await client
      .from('appointments')
      .insert({
        organization_id: organizationId,
        clinic_id: clinicId,
        doctor_id: doctorId,
        patient_id: patientId,
        start_at: startedAt.toISOString(),
        end_at: endedAt.toISOString(),
        status: 'completed',
        visit_type: 'first_visit',
        booking_source: 'patient_portal',
        fee_amount: doctor.fee,
        payment_status: 'paid_online',
        completed_at: endedAt.toISOString(),
      })
      .select('id')
      .single();
    fail(`insert appointment for ${doctor.handle}`, appointmentError);

    const { error: reviewError } = await client.from('reviews').insert({
      appointment_id: appointment?.id,
      doctor_id: doctorId,
      patient_id: patientId,
      rating: review.rating,
      comment: review.comment,
      is_published: true,
    });
    fail(`insert review for ${doctor.handle}`, reviewError);
    created += 1;
  }
  return created;
}

async function main(): Promise<void> {
  const client = admin();
  const patientIds: string[] = [];
  for (const patient of DEMO_PATIENTS) {
    patientIds.push(
      await ensureUser(
        client,
        `${patient.handle}@${DEMO_EMAIL_DOMAIN}`,
        patient.fullName,
        'patient',
      ),
    );
  }

  const totals = { clinics: 0, doctors: 0, availability: 0, reviews: 0 };
  for (const clinic of DEMO_CLINICS) {
    if (!clinic.slug.startsWith(DEMO_SLUG_PREFIX)) {
      throw new Error(`Demo slug must start with ${DEMO_SLUG_PREFIX}: ${clinic.slug}`);
    }
    const result = await seedClinic(client, clinic, patientIds);
    totals.clinics += 1;
    totals.doctors += result.doctors;
    totals.availability += result.availability;
    totals.reviews += result.reviews;
    console.log(
      `seeded ${clinic.organizationName} (${clinic.city}): ${result.doctors} doctors, ` +
        `${result.availability} availability blocks, ${result.reviews} new reviews`,
    );
  }
  console.log('Demo seed complete.', { ...totals, logins: demoEmails().length });
}

main().catch((error: unknown) => {
  console.error('Demo seed failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
