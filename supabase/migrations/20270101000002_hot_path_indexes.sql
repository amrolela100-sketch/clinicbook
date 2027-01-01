-- =============================================================================
-- Migration: 20270101000002_hot_path_indexes.sql
-- Non-transactional concurrent indexes for hot paths, cron jobs, and FKs (DB-09 / MED-08).
-- Note: CREATE INDEX CONCURRENTLY cannot run inside BEGIN/COMMIT.
-- =============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_active_patient_phone
  ON public.users (phone)
  WHERE role = 'patient' AND status = 'active' AND phone IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_availability_exceptions_doctor_window
  ON public.availability_exceptions (doctor_id, start_at, end_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_reviews_doctor_published_created
  ON public.reviews (doctor_id, created_at DESC)
  WHERE is_published = true;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notifications_user_created
  ON public.notifications (user_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_appointments_confirmed_noshow_cron
  ON public.appointments (end_at)
  WHERE status = 'confirmed' AND checked_in_at IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_appointments_confirmed_reminder_cron
  ON public.appointments (start_at)
  WHERE status = 'confirmed';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_subscriptions_expiring_cron
  ON public.subscriptions (current_period_end)
  WHERE status IN ('active', 'trialing');

-- Foreign key leading indexes to eliminate sequential scans on joins/updates
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_organizations_owner_id
  ON public.organizations (owner_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_clinics_organization_id
  ON public.clinics (organization_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_doctors_organization_id
  ON public.doctors (organization_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_organization_members_user_id
  ON public.organization_members (user_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_organization_members_clinic_id
  ON public.organization_members (clinic_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_medical_records_organization_id
  ON public.medical_records (organization_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_actor_id
  ON public.audit_logs (actor_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_billing_requests_requested_by
  ON public.billing_requests (requested_by);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_appointments_clinic_id
  ON public.appointments (clinic_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_appointments_cancelled_by
  ON public.appointments (cancelled_by);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_availability_exceptions_clinic_id
  ON public.availability_exceptions (clinic_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_reviews_patient_id
  ON public.reviews (patient_id);
