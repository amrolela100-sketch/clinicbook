/**
 * Removes exactly what scripts/seed-demo-supabase.ts created.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/teardown-demo-supabase.ts
 *
 * It only touches rows reached through the demo clinic slugs and the
 * demo.*@clinicbook.demo logins, so real clinics, doctors and patients in the
 * same project are left alone. Safe to run twice.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DEMO_CLINICS, DEMO_SLUG_PREFIX, demoEmails } from './demo-seed-data';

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

async function removeClinic(client: SupabaseClient, slug: string): Promise<boolean> {
  if (!slug.startsWith(DEMO_SLUG_PREFIX)) {
    throw new Error(`Refusing to tear down a non-demo slug: ${slug}`);
  }
  const { data: org, error: orgError } = await client
    .from('organizations')
    .select('id')
    .eq('slug', slug)
    .maybeSingle();
  fail(`read organization ${slug}`, orgError);
  if (!org?.id) return false;
  const organizationId = org.id as string;

  const { data: doctors, error: doctorError } = await client
    .from('doctors')
    .select('id')
    .eq('organization_id', organizationId);
  fail(`read doctors ${slug}`, doctorError);
  const doctorIds = (doctors ?? []).map((row) => row.id as string);

  // Appointments and reviews first: both hold RESTRICT references to clinics and doctors.
  const { error: appointmentError } = await client
    .from('appointments')
    .delete()
    .eq('organization_id', organizationId);
  fail(`delete appointments ${slug}`, appointmentError);

  if (doctorIds.length) {
    const { error: reviewError } = await client.from('reviews').delete().in('doctor_id', doctorIds);
    fail(`delete reviews ${slug}`, reviewError);
    const { error: availabilityError } = await client
      .from('availability')
      .delete()
      .in('doctor_id', doctorIds);
    fail(`delete availability ${slug}`, availabilityError);
  }

  const { error: memberError } = await client
    .from('organization_members')
    .delete()
    .eq('organization_id', organizationId);
  fail(`delete memberships ${slug}`, memberError);

  const { error: clinicDeleteError } = await client
    .from('clinics')
    .delete()
    .eq('organization_id', organizationId);
  fail(`delete clinics ${slug}`, clinicDeleteError);

  const { error: subscriptionError } = await client
    .from('subscriptions')
    .delete()
    .eq('organization_id', organizationId);
  fail(`delete subscription ${slug}`, subscriptionError);

  const { error: doctorDeleteError } = await client
    .from('doctors')
    .delete()
    .eq('organization_id', organizationId);
  fail(`delete doctors ${slug}`, doctorDeleteError);

  const { error: orgDeleteError } = await client
    .from('organizations')
    .delete()
    .eq('id', organizationId);
  fail(`delete organization ${slug}`, orgDeleteError);
  return true;
}

async function removeLogin(client: SupabaseClient, email: string): Promise<boolean> {
  const { data: profile, error: readError } = await client
    .from('users')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  fail(`read user ${email}`, readError);
  if (!profile?.id) return false;
  const { error } = await client.auth.admin.deleteUser(profile.id as string);
  fail(`delete login ${email}`, error);
  return true;
}

async function main(): Promise<void> {
  const client = admin();
  let clinics = 0;
  for (const clinic of DEMO_CLINICS) {
    if (await removeClinic(client, clinic.slug)) {
      clinics += 1;
      console.log(`removed ${clinic.organizationName} (${clinic.slug})`);
    } else {
      console.log(`nothing to remove for ${clinic.slug}`);
    }
  }

  let logins = 0;
  for (const email of demoEmails()) {
    if (await removeLogin(client, email)) logins += 1;
  }
  console.log('Demo teardown complete.', { clinics, logins });
}

main().catch((error: unknown) => {
  console.error('Demo teardown failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
