-- =============================================================================
-- Migration: 20270101000001_audit_security_and_parity_hardening.sql
-- Addresses all verified database, RLS, RPC, and parity findings:
--   HIGH-02 (DB-01): Enforce u.role='patient' and protect walk-in phone lookups
--   HIGH-03 (DB-05): Close authenticated direct SELECT on public.reviews
--   HIGH-04 (DB-03): Enforce max_clinics & active subscription via create_clinic_atomic
--   HIGH-05 (DB-02): Enable pgcrypto in extensions schema and harden provision_platform_admin
--   HIGH-06 (DB-04): Allow solo clinic_owner encounters in transition_appointment
--   MED-01  (DB-11): Reject unknown cities in onboard_organization_atomic
--   MED-05  (DB-06): Scope availability_exceptions clinic_id and created_by in RLS
--   MED-06  (DB-07): Atomic mark_appointment_paid_cash RPC; revoke direct payment_status UPDATE
--   MED-07  (DB-08): Revoke PUBLIC/anon EXECUTE on legacy helper/trigger functions
--   MED-10  (DB-12): Require active user & org membership in get_available_slots & _validate_booking_slot
--   MED-12  (DB-15): Deduplicate legacy audit writes and add audit_logs immutability trigger
--   LOW-04  (DB-17/18): Case-insensitive unique indexes + updated healthcheck()
-- =============================================================================

BEGIN;

-- 1. pgcrypto extension in dedicated schema for Supabase parity (HIGH-05 / DB-02)
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 2. Close authenticated direct reads on public.reviews (HIGH-03 / DB-05)
-- Public reviews are served exclusively through public.public_reviews(uuid).
DROP POLICY IF EXISTS published_reviews ON public.reviews;
DROP POLICY IF EXISTS own_reviews_read ON public.reviews;
CREATE POLICY own_reviews_read ON public.reviews
  FOR SELECT TO authenticated
  USING (patient_id = auth.uid());

-- 3. Restrict direct INSERT on public.clinics; enforce quota atomically (HIGH-04 / DB-03)
DROP POLICY IF EXISTS owner_clinic_insert ON public.clinics;
REVOKE INSERT ON TABLE public.clinics FROM authenticated;

CREATE OR REPLACE FUNCTION public.create_clinic_atomic(
  p_organization_id uuid,
  p_city_id uuid,
  p_name text,
  p_slug text,
  p_district text,
  p_address text,
  p_phone text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub public.subscriptions;
  v_clinic_count int;
  v_clinic_id uuid := gen_random_uuid();
BEGIN
  IF auth.uid() IS NULL
    OR public.current_app_role() <> 'clinic_owner'
    OR NOT public.is_org_owner(p_organization_id) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_name IS NULL OR length(trim(p_name)) < 2
    OR p_slug IS NULL OR length(trim(p_slug)) < 2
    OR p_district IS NULL OR length(trim(p_district)) < 2
    OR p_address IS NULL OR length(trim(p_address)) < 2
    OR p_phone IS NULL OR length(trim(p_phone)) < 7 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  -- Serialize branch creation against subscription row so concurrent requests cannot exceed max_clinics.
  SELECT * INTO v_sub
  FROM public.subscriptions s
  WHERE s.organization_id = p_organization_id
  FOR UPDATE;

  IF NOT FOUND
    OR v_sub.status NOT IN ('active', 'trialing')
    OR v_sub.current_period_end <= now() THEN
    RAISE EXCEPTION 'SUBSCRIPTION_INACTIVE' USING ERRCODE = 'P0008';
  END IF;

  SELECT count(*)::int INTO v_clinic_count
  FROM public.clinics c
  WHERE c.organization_id = p_organization_id;

  IF v_clinic_count >= v_sub.max_clinics THEN
    RAISE EXCEPTION 'CLINIC_LIMIT_REACHED' USING ERRCODE = 'P0008';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.cities ci WHERE ci.id = p_city_id AND ci.is_active = true
  ) THEN
    RAISE EXCEPTION 'INVALID_CITY' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.clinics(
    id, organization_id, city_id, name, slug, district, address, phone,
    timezone, cancel_window_hours, pending_expiry_hours, min_lead_minutes,
    auto_confirm_bookings, is_active
  ) VALUES (
    v_clinic_id, p_organization_id, p_city_id, trim(p_name), trim(p_slug),
    trim(p_district), trim(p_address), trim(p_phone),
    'Asia/Damascus', 2, 12, 60, false, true
  );

  RETURN v_clinic_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_clinic_atomic(uuid, uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_clinic_atomic(uuid, uuid, text, text, text, text, text) TO authenticated;

-- 4. Atomic cash payment collection RPC (MED-06 / DB-07)
DROP POLICY IF EXISTS staff_appointment_update ON public.appointments;
REVOKE UPDATE(payment_status) ON TABLE public.appointments FROM authenticated;

CREATE OR REPLACE FUNCTION public.mark_appointment_paid_cash(p_appointment_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_appt public.appointments;
  v_role user_role;
BEGIN
  v_role := public.current_app_role();
  IF auth.uid() IS NULL OR v_role NOT IN ('doctor', 'receptionist', 'clinic_owner') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_appt
  FROM public.appointments
  WHERE id = p_appointment_id
  FOR UPDATE;

  IF NOT FOUND
    OR NOT public.can_read_appointment(
      v_appt.organization_id, v_appt.clinic_id, v_appt.doctor_id, v_appt.patient_id
    ) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF v_appt.status NOT IN ('confirmed', 'checked_in', 'completed') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATE' USING ERRCODE = '22023';
  END IF;

  IF v_appt.payment_status <> 'unpaid' THEN
    RAISE EXCEPTION 'ALREADY_PAID' USING ERRCODE = '23505';
  END IF;

  UPDATE public.appointments
  SET payment_status = 'paid_cash', updated_at = now()
  WHERE id = p_appointment_id;

  RETURN p_appointment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_appointment_paid_cash(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_appointment_paid_cash(uuid) TO authenticated;

-- 5. Strengthen availability_exceptions RLS (MED-05 / DB-06)
DROP POLICY IF EXISTS doctor_owner_exception_all ON public.availability_exceptions;
DROP POLICY IF EXISTS doctor_owner_exception_insert ON public.availability_exceptions;
DROP POLICY IF EXISTS doctor_owner_exception_delete ON public.availability_exceptions;

CREATE POLICY doctor_owner_exception_insert ON public.availability_exceptions
  FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.doctors d
      WHERE d.id = doctor_id
        AND (
          (d.id = auth.uid() AND public.current_app_role() = 'doctor')
          OR (public.current_app_role() = 'clinic_owner' AND public.is_org_owner(d.organization_id))
        )
        AND (
          clinic_id IS NULL
          OR EXISTS (
            SELECT 1 FROM public.clinics c
            WHERE c.id = availability_exceptions.clinic_id
              AND c.organization_id = d.organization_id
          )
        )
    )
  );

CREATE POLICY doctor_owner_exception_delete ON public.availability_exceptions
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.doctors d
      WHERE d.id = doctor_id
        AND (
          (d.id = auth.uid() AND public.current_app_role() = 'doctor')
          OR (public.current_app_role() = 'clinic_owner' AND public.is_org_owner(d.organization_id))
        )
    )
  );

-- 6. Harden _validate_booking_slot & get_available_slots (MED-10 / DB-12)
CREATE OR REPLACE FUNCTION public._validate_booking_slot(
  p_doctor_id uuid,
  p_clinic_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz
)
RETURNS TABLE(
  out_organization_id uuid,
  out_consultation_fee numeric,
  out_follow_up_fee numeric,
  out_auto_confirm_bookings boolean,
  out_pending_expiry_hours int,
  out_expiry_before_start_mins int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d doctors;
  c clinics;
  s subscriptions;
  v_duration int;
  local_start timestamp;
  local_end timestamp;
BEGIN
  SELECT doc.* INTO d
  FROM public.doctors doc
  JOIN public.users u ON u.id = doc.id AND u.status = 'active'
  WHERE doc.id = p_doctor_id
    AND doc.verification_status = 'approved'
    AND doc.is_listed_publicly = true;
  IF NOT FOUND OR NOT public.org_is_bookable(d.organization_id) THEN
    RAISE EXCEPTION 'DOCTOR_OR_ORGANIZATION_UNAVAILABLE' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.organization_members om
    WHERE om.organization_id = d.organization_id
      AND om.user_id = d.id
      AND om.is_active = true
      AND (om.clinic_id IS NULL OR om.clinic_id = p_clinic_id)
  ) THEN
    RAISE EXCEPTION 'DOCTOR_OR_ORGANIZATION_UNAVAILABLE' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO c FROM public.clinics cl
  WHERE cl.id = p_clinic_id AND cl.organization_id = d.organization_id AND cl.is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLINIC_UNAVAILABLE' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO s FROM public.subscriptions sub WHERE sub.organization_id = d.organization_id;
  IF p_start_at < now() + make_interval(mins => c.min_lead_minutes) THEN
    RAISE EXCEPTION 'SLOT_TOO_SOON' USING ERRCODE = 'P0004';
  END IF;
  IF p_start_at > now() + make_interval(days => s.booking_horizon_days) THEN
    RAISE EXCEPTION 'SLOT_BEYOND_HORIZON' USING ERRCODE = 'P0005';
  END IF;

  local_start := p_start_at AT TIME ZONE c.timezone;
  local_end := p_end_at AT TIME ZONE c.timezone;

  SELECT av.slot_duration_minutes INTO v_duration FROM public.availability av
  WHERE av.doctor_id = p_doctor_id
    AND av.clinic_id = p_clinic_id
    AND av.is_active = true
    AND av.day_of_week = extract(dow FROM local_start)
    AND local_start::date = local_end::date
    AND local_start::time >= av.start_time
    AND local_end::time <= av.end_time
    AND extract(epoch FROM (p_end_at - p_start_at)) = av.slot_duration_minutes * 60
    AND mod(extract(epoch FROM (local_start::time - av.start_time)), av.slot_duration_minutes * 60) = 0
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SLOT_OUTSIDE_AVAILABILITY' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.availability_exceptions e
    WHERE e.doctor_id = p_doctor_id
      AND (e.clinic_id IS NULL OR e.clinic_id = p_clinic_id)
      AND e.start_at < p_end_at
      AND e.end_at > p_start_at
  ) THEN
    RAISE EXCEPTION 'SLOT_IN_EXCEPTION' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT
    d.organization_id,
    d.consultation_fee,
    d.follow_up_fee,
    c.auto_confirm_bookings,
    c.pending_expiry_hours,
    c.expiry_before_start_mins;
END;
$$;

REVOKE ALL ON FUNCTION public._validate_booking_slot(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_available_slots(p_doctor_id uuid, p_clinic_id uuid, p_date date)
RETURNS TABLE(start_at timestamptz, end_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH eligible AS (
    SELECT c.*, s.booking_horizon_days
    FROM public.clinics c
    JOIN public.doctors d ON d.organization_id = c.organization_id AND d.id = p_doctor_id
    JOIN public.users u ON u.id = d.id AND u.status = 'active'
    JOIN public.subscriptions s ON s.organization_id = c.organization_id
    WHERE c.id = p_clinic_id
      AND c.is_active
      AND d.verification_status = 'approved'
      AND d.is_listed_publicly
      AND public.org_is_bookable(c.organization_id)
      AND EXISTS (
        SELECT 1 FROM public.organization_members om
        WHERE om.organization_id = d.organization_id
          AND om.user_id = d.id
          AND om.is_active = true
          AND (om.clinic_id IS NULL OR om.clinic_id = p_clinic_id)
      )
  ), generated AS (
    SELECT DISTINCT
      slot AS start_at,
      slot + make_interval(mins => a.slot_duration_minutes) AS end_at,
      e.min_lead_minutes,
      e.booking_horizon_days
    FROM eligible e
    JOIN public.availability a
      ON a.clinic_id = e.id
      AND a.doctor_id = p_doctor_id
      AND a.is_active
      AND a.day_of_week = extract(dow FROM p_date)
    CROSS JOIN LATERAL generate_series(
      (p_date + a.start_time) AT TIME ZONE e.timezone,
      ((p_date + a.end_time) AT TIME ZONE e.timezone) - make_interval(mins => a.slot_duration_minutes),
      make_interval(mins => a.slot_duration_minutes)
    ) slot
  )
  SELECT g.start_at, g.end_at
  FROM generated g
  WHERE g.start_at >= now() + make_interval(mins => g.min_lead_minutes)
    AND g.start_at <= now() + make_interval(days => g.booking_horizon_days)
    AND NOT EXISTS (
      SELECT 1 FROM public.appointments a
      WHERE a.doctor_id = p_doctor_id
        AND a.start_at < g.end_at
        AND a.end_at > g.start_at
        AND (a.status IN ('confirmed', 'checked_in') OR (a.status = 'pending' AND a.expires_at > now()))
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.availability_exceptions x
      WHERE x.doctor_id = p_doctor_id
        AND (x.clinic_id IS NULL OR x.clinic_id = p_clinic_id)
        AND x.start_at < g.end_at
        AND x.end_at > g.start_at
    )
  ORDER BY g.start_at;
$$;

REVOKE ALL ON FUNCTION public.get_available_slots(uuid, uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_available_slots(uuid, uuid, date) TO anon, authenticated;

-- 7. Harden create_appointment_atomic (remove legacy duplicate audit write)
CREATE OR REPLACE FUNCTION public.create_appointment_atomic(
  p_patient_id uuid,
  p_doctor_id uuid,
  p_clinic_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_visit_type visit_type DEFAULT 'first_visit',
  p_patient_notes text DEFAULT NULL
)
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_slot record;
  a public.appointments;
  v_status appointment_status;
  expiry timestamptz;
BEGIN
  IF auth.uid() IS NULL OR p_patient_id IS DISTINCT FROM auth.uid() OR public.current_app_role() <> 'patient' THEN
    RAISE EXCEPTION 'UNAUTHORIZED_PATIENT' USING ERRCODE = '42501';
  END IF;
  IF p_start_at IS NULL OR p_end_at IS NULL OR p_end_at <= p_start_at OR length(coalesce(p_patient_notes, '')) > 1000 OR p_visit_type = 'walk_in' THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.users WHERE id = p_patient_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PATIENT_INACTIVE' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_doctor_id::text, 0));
  UPDATE public.appointments
  SET status = 'expired', updated_at = now()
  WHERE id IN (
    SELECT id FROM public.appointments
    WHERE status = 'pending' AND expires_at <= now() AND (doctor_id = p_doctor_id OR patient_id = p_patient_id)
    ORDER BY id
  );

  SELECT * INTO v_slot FROM public._validate_booking_slot(p_doctor_id, p_clinic_id, p_start_at, p_end_at);

  IF (
    SELECT count(*) FROM public.appointments
    WHERE patient_id = p_patient_id AND status IN ('pending', 'confirmed', 'checked_in') AND end_at > now()
  ) >= 3 THEN
    RAISE EXCEPTION 'MAX_ACTIVE_BOOKINGS_REACHED' USING ERRCODE = 'P0006';
  END IF;

  v_status := CASE WHEN v_slot.out_auto_confirm_bookings THEN 'confirmed'::appointment_status ELSE 'pending'::appointment_status END;
  IF v_status = 'pending' THEN
    expiry := least(
      now() + make_interval(hours => v_slot.out_pending_expiry_hours),
      p_start_at - make_interval(mins => v_slot.out_expiry_before_start_mins)
    );
    IF expiry <= now() THEN
      RAISE EXCEPTION 'HOLD_EXPIRES_IMMEDIATELY' USING ERRCODE = 'P0004';
    END IF;
  END IF;

  INSERT INTO public.appointments(
    organization_id, clinic_id, doctor_id, patient_id, start_at, end_at,
    status, visit_type, booking_source, fee_amount, expires_at, patient_notes
  )
  VALUES (
    v_slot.out_organization_id, p_clinic_id, p_doctor_id, p_patient_id, p_start_at, p_end_at,
    v_status, p_visit_type, 'patient_portal',
    CASE WHEN p_visit_type = 'follow_up' THEN v_slot.out_follow_up_fee ELSE v_slot.out_consultation_fee END,
    expiry, p_patient_notes
  )
  RETURNING * INTO a;

  -- Audit event is emitted authoritatively by trg_audit_appointments (source = 'database').
  RETURN a;
END;
$$;

REVOKE ALL ON FUNCTION public.create_appointment_atomic(uuid, uuid, uuid, timestamptz, timestamptz, visit_type, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_appointment_atomic(uuid, uuid, uuid, timestamptz, timestamptz, visit_type, text) TO authenticated;

-- 8. Harden create_staff_appointment_atomic & get_tenant_appointments (HIGH-02 / DB-01, MED-12)
CREATE OR REPLACE FUNCTION public.create_staff_appointment_atomic(
  p_doctor_id uuid,
  p_clinic_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_visit_type visit_type DEFAULT 'first_visit',
  p_patient_id uuid DEFAULT NULL,
  p_walk_in_name text DEFAULT NULL,
  p_walk_in_phone text DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_role user_role;
  v_doc_org_id uuid;
  v_slot record;
  a public.appointments;
  p_user public.users;
  v_resolved_patient_id uuid;
  v_phone_match_count int;
  v_booking_source booking_source;
  v_fee numeric;
  v_walk_name text;
  v_walk_phone text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  v_caller_role := public.current_app_role();
  IF v_caller_role NOT IN ('doctor', 'receptionist', 'clinic_owner') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_start_at IS NULL OR p_end_at IS NULL OR p_end_at <= p_start_at OR length(coalesce(p_notes, '')) > 1000 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  SELECT doc.organization_id INTO v_doc_org_id FROM public.doctors doc WHERE doc.id = p_doctor_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DOCTOR_OR_ORGANIZATION_UNAVAILABLE' USING ERRCODE = 'P0002';
  END IF;

  IF v_caller_role = 'clinic_owner' THEN
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v_doc_org_id AND o.owner_id = auth.uid()) THEN
      RAISE EXCEPTION 'TENANT_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  ELSIF v_caller_role = 'doctor' THEN
    IF p_doctor_id <> auth.uid() OR NOT public.is_org_member(v_doc_org_id) THEN
      RAISE EXCEPTION 'DOCTOR_MISMATCH' USING ERRCODE = '42501';
    END IF;
  ELSIF v_caller_role = 'receptionist' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.organization_members om
      WHERE om.organization_id = v_doc_org_id
        AND om.clinic_id = p_clinic_id
        AND om.user_id = auth.uid()
        AND om.is_active = true
        AND om.member_role = 'receptionist'
    ) THEN
      RAISE EXCEPTION 'RECEPTIONIST_CLINIC_MISMATCH' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_resolved_patient_id := p_patient_id;
  IF v_resolved_patient_id IS NOT NULL THEN
    -- Only active patient accounts may be booked; blocks targeting staff/admin/competitor UUIDs.
    SELECT * INTO p_user
    FROM public.users u
    WHERE u.id = v_resolved_patient_id
      AND u.role = 'patient'
      AND u.status = 'active';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PATIENT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    v_walk_name := NULL;
    v_walk_phone := NULL;
  ELSE
    v_walk_name := NULLIF(trim(coalesce(p_walk_in_name, '')), '');
    v_walk_phone := NULLIF(trim(coalesce(p_walk_in_phone, '')), '');
    IF v_walk_phone IS NOT NULL AND length(v_walk_phone) >= 7 THEN
      SELECT count(*)::int, min(u.id::text)::uuid
        INTO v_phone_match_count, v_resolved_patient_id
      FROM public.users u
      WHERE u.role = 'patient'
        AND u.status = 'active'
        AND u.phone = v_walk_phone;
      IF v_phone_match_count <> 1 THEN
        v_resolved_patient_id := NULL;
      END IF;
    END IF;

    IF v_resolved_patient_id IS NULL THEN
      IF v_walk_name IS NULL OR length(v_walk_name) < 2 OR v_walk_phone IS NULL OR length(v_walk_phone) < 7 THEN
        RAISE EXCEPTION 'WALK_IN_NAME_AND_PHONE_REQUIRED' USING ERRCODE = '22023';
      END IF;
    ELSE
      -- Keep desk-supplied walk-in display info so phone matching never silently reveals profile names.
      IF v_walk_name IS NULL OR length(v_walk_name) < 2 THEN
        v_walk_name := 'مريض';
      END IF;
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_doctor_id::text, 0));

  UPDATE public.appointments
  SET status = 'expired', updated_at = now()
  WHERE status = 'pending' AND expires_at <= now() AND doctor_id = p_doctor_id;

  SELECT * INTO v_slot FROM public._validate_booking_slot(p_doctor_id, p_clinic_id, p_start_at, p_end_at);

  v_booking_source := CASE WHEN v_caller_role = 'doctor' THEN 'doctor_direct'::booking_source ELSE 'reception_desk'::booking_source END;
  v_fee := CASE WHEN p_visit_type = 'follow_up' THEN v_slot.out_follow_up_fee ELSE v_slot.out_consultation_fee END;

  INSERT INTO public.appointments(
    organization_id, clinic_id, doctor_id, patient_id,
    walk_in_patient_name, walk_in_patient_phone,
    start_at, end_at, status, visit_type, booking_source,
    fee_amount, expires_at, patient_notes
  )
  VALUES (
    v_slot.out_organization_id, p_clinic_id, p_doctor_id, v_resolved_patient_id,
    v_walk_name, v_walk_phone,
    p_start_at, p_end_at, 'confirmed', p_visit_type, v_booking_source,
    v_fee, NULL, p_notes
  )
  RETURNING * INTO a;

  -- Audit event is emitted authoritatively by trg_audit_appointments (source = 'database').
  RETURN a;
END;
$$;

REVOKE ALL ON FUNCTION public.create_staff_appointment_atomic(uuid, uuid, timestamptz, timestamptz, visit_type, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_staff_appointment_atomic(uuid, uuid, timestamptz, timestamptz, visit_type, uuid, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_tenant_appointments(p_org uuid)
RETURNS TABLE(
  id uuid,
  organization_id uuid,
  clinic_id uuid,
  doctor_id uuid,
  patient_id uuid,
  patient_name text,
  patient_phone text,
  start_at timestamptz,
  end_at timestamptz,
  status appointment_status,
  visit_type visit_type,
  booking_source booking_source,
  fee_amount numeric,
  payment_status payment_status,
  expires_at timestamptz,
  patient_notes text,
  cancel_reason text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_org_member(p_org) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    a.id,
    a.organization_id,
    a.clinic_id,
    a.doctor_id,
    a.patient_id,
    COALESCE(NULLIF(trim(a.walk_in_patient_name), ''), u.full_name, 'مريض') AS patient_name,
    COALESCE(NULLIF(trim(a.walk_in_patient_phone), ''), u.phone, '') AS patient_phone,
    a.start_at,
    a.end_at,
    a.status,
    a.visit_type,
    a.booking_source,
    a.fee_amount,
    a.payment_status,
    a.expires_at,
    a.patient_notes,
    a.cancel_reason,
    a.created_at
  FROM public.appointments a
  LEFT JOIN public.users u ON u.id = a.patient_id
  WHERE a.organization_id = p_org
    AND public.can_read_appointment(a.organization_id, a.clinic_id, a.doctor_id, a.patient_id)
  ORDER BY a.start_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_tenant_appointments(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tenant_appointments(uuid) TO authenticated;

-- 9. Solo clinic_owner clinical transition parity & remove legacy audit insert (HIGH-06 / DB-04, MED-12)
CREATE OR REPLACE FUNCTION public.transition_appointment(
  p_id uuid,
  p_next appointment_status,
  p_reason text DEFAULT NULL
)
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  a public.appointments;
  c public.clinics;
  v_role user_role;
  v_administrative_staff boolean;
  v_clinical_staff boolean;
  v_allowed boolean := false;
BEGIN
  v_role := public.current_app_role();

  SELECT * INTO a
  FROM public.appointments
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND
    OR v_role IS NULL
    OR NOT public.can_read_appointment(a.organization_id, a.clinic_id, a.doctor_id, a.patient_id)
  THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM public.clinics WHERE id = a.clinic_id;
  v_administrative_staff := v_role IN ('doctor', 'receptionist', 'clinic_owner');
  v_clinical_staff := v_role IN ('doctor', 'receptionist')
    OR public.is_encounter_doctor(a.doctor_id, a.organization_id);

  IF a.status = 'pending' THEN
    v_allowed :=
      (p_next = 'cancelled' AND v_role = 'patient' AND a.patient_id = auth.uid())
      OR (
        p_next = 'confirmed'
        AND v_administrative_staff
        AND now() < a.start_at
        AND now() < a.expires_at
      )
      OR (
        p_next = 'rejected'
        AND v_administrative_staff
        AND length(trim(coalesce(p_reason, ''))) > 0
      );
  ELSIF a.status = 'confirmed' THEN
    v_allowed :=
      (
        p_next = 'cancelled'
        AND (
          (
            v_role = 'patient'
            AND a.patient_id = auth.uid()
            AND a.start_at - now() >= make_interval(hours => c.cancel_window_hours)
          )
          OR (
            v_administrative_staff
            AND length(trim(coalesce(p_reason, ''))) > 0
          )
        )
      )
      OR (p_next = 'checked_in' AND v_clinical_staff)
      OR (p_next = 'no_show' AND v_clinical_staff AND now() >= a.start_at)
      OR (
        p_next = 'completed'
        AND public.is_encounter_doctor(a.doctor_id, a.organization_id)
        AND now() >= a.start_at
      );
  ELSIF a.status = 'checked_in' THEN
    v_allowed :=
      p_next = 'completed'
      AND public.is_encounter_doctor(a.doctor_id, a.organization_id)
      AND now() >= a.start_at;
  END IF;

  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE = '22023';
  END IF;

  UPDATE public.appointments
  SET
    status = p_next,
    cancel_reason = CASE
      WHEN p_next IN ('cancelled', 'rejected') THEN p_reason
      ELSE cancel_reason
    END,
    cancelled_by = CASE
      WHEN p_next IN ('cancelled', 'rejected') THEN auth.uid()
      ELSE cancelled_by
    END,
    checked_in_at = CASE WHEN p_next = 'checked_in' THEN now() ELSE checked_in_at END,
    completed_at = CASE WHEN p_next = 'completed' THEN now() ELSE completed_at END,
    updated_at = now()
  WHERE id = p_id
  RETURNING * INTO a;

  -- Audit event is emitted authoritatively by trg_audit_appointments (source = 'database').
  RETURN a;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_appointment(uuid, appointment_status, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_appointment(uuid, appointment_status, text) TO authenticated;

-- 10. Reject unknown cities in onboard_organization_atomic (MED-01 / DB-11)
CREATE OR REPLACE FUNCTION public.onboard_organization_atomic(
  p_owner_id uuid,
  p_owner_email text,
  p_owner_name text,
  p_org_name text,
  p_city_name text,
  p_district text,
  p_phone text,
  p_license text,
  p_tier subscription_tier,
  p_doctor_user_id uuid DEFAULT NULL,
  p_doctor_email text DEFAULT NULL,
  p_doctor_name text DEFAULT NULL,
  p_specialty_name text DEFAULT NULL,
  p_address text DEFAULT NULL
)
RETURNS TABLE(organization_id uuid, clinic_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner public.users;
  v_city_id uuid;
  v_spec_id uuid;
  v_org_id uuid := gen_random_uuid();
  v_clinic_id uuid := gen_random_uuid();
  v_doc_id uuid := COALESCE(p_doctor_user_id, p_owner_id);
  v_address text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_owner FROM public.users u WHERE u.id = p_owner_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'OWNER_PROFILE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF v_owner.status <> 'active' OR v_owner.role NOT IN ('patient', 'clinic_owner')
    OR lower(v_owner.email) IS DISTINCT FROM lower(trim(p_owner_email)) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.owner_id = p_owner_id)
    OR EXISTS (SELECT 1 FROM public.organization_members om WHERE om.user_id = p_owner_id) THEN
    RAISE EXCEPTION 'ALREADY_ONBOARDED' USING ERRCODE = '23505';
  END IF;
  IF p_tier IS DISTINCT FROM 'solo_starter' THEN
    RAISE EXCEPTION 'TIER_REQUIRES_APPROVAL' USING ERRCODE = 'P0008';
  END IF;

  IF v_doc_id <> p_owner_id THEN
    PERFORM public.require_pending_invitation(
      v_doc_id, p_doctor_email, p_owner_id, 'clinic_onboarding'
    );
  END IF;

  SELECT c.id INTO v_city_id
  FROM public.cities c
  WHERE c.is_active = true
    AND (c.name_ar = trim(p_city_name) OR lower(c.name_en) = lower(trim(p_city_name)) OR lower(c.slug) = lower(trim(p_city_name)))
  LIMIT 1;
  IF v_city_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_CITY' USING ERRCODE = '22023';
  END IF;

  IF p_specialty_name IS NOT NULL AND length(trim(p_specialty_name)) > 0 THEN
    SELECT sp.id INTO v_spec_id FROM public.specialties sp
    WHERE sp.name_ar = trim(p_specialty_name) AND sp.is_active LIMIT 1;
  END IF;
  IF v_spec_id IS NULL THEN
    SELECT sp.id INTO v_spec_id FROM public.specialties sp
    WHERE sp.name_ar = 'الطب العام' OR sp.slug = 'general' LIMIT 1;
  END IF;
  IF v_spec_id IS NULL THEN
    SELECT sp.id INTO v_spec_id FROM public.specialties sp ORDER BY sp.id LIMIT 1;
  END IF;
  IF v_spec_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_SPECIALTY' USING ERRCODE = '22023';
  END IF;

  v_address := COALESCE(NULLIF(trim(p_address), ''), trim(p_district));

  UPDATE public.users SET role = 'clinic_owner',
    full_name = COALESCE(NULLIF(trim(p_owner_name), ''), full_name),
    phone = COALESCE(NULLIF(trim(p_phone), ''), phone), updated_at = now()
  WHERE id = p_owner_id;

  INSERT INTO public.organizations(id, name, slug, owner_id, tax_or_license_number, verification_status, is_active)
  VALUES (v_org_id, trim(p_org_name), 'org-' || substr(v_org_id::text, 1, 12), p_owner_id, trim(p_license), 'pending', true);
  INSERT INTO public.subscriptions(
    organization_id, tier, status, max_doctors, max_clinics, booking_horizon_days,
    current_period_start, current_period_end
  ) VALUES (
    v_org_id, 'solo_starter', 'trialing', 1, 1, 30, now(), now() + interval '14 days'
  );
  INSERT INTO public.clinics(
    id, organization_id, city_id, name, slug, district, address, phone, timezone,
    cancel_window_hours, pending_expiry_hours, min_lead_minutes, auto_confirm_bookings, is_active
  ) VALUES (
    v_clinic_id, v_org_id, v_city_id, 'الفرع الرئيسي', 'clinic-' || substr(v_clinic_id::text, 1, 12),
    trim(p_district), v_address, trim(p_phone), 'Asia/Damascus', 2, 12, 60, false, true
  );
  INSERT INTO public.organization_members(organization_id, clinic_id, user_id, member_role, is_active)
  VALUES (v_org_id, v_clinic_id, p_owner_id, 'owner', true);

  IF v_doc_id <> p_owner_id THEN
    UPDATE public.users SET role = 'doctor',
      full_name = COALESCE(NULLIF(trim(p_doctor_name), ''), full_name), updated_at = now()
    WHERE id = v_doc_id;
    INSERT INTO public.organization_members(organization_id, clinic_id, user_id, member_role, is_active)
    VALUES (v_org_id, v_clinic_id, v_doc_id, 'doctor', true);
  END IF;
  INSERT INTO public.doctors(
    id, organization_id, specialty_id, license_number, title_ar, bio_ar,
    consultation_fee, follow_up_fee, verification_status, is_listed_publicly
  ) VALUES (
    v_doc_id, v_org_id, v_spec_id, trim(p_license), 'طبيب عام',
    'رعاية أولية واستشارات طبية عامة.', 25, 15, 'pending', false
  );
  RETURN QUERY SELECT v_org_id, v_clinic_id;
END;
$$;

REVOKE ALL ON FUNCTION public.onboard_organization_atomic(
  uuid, text, text, text, text, text, text, text, subscription_tier, uuid, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onboard_organization_atomic(
  uuid, text, text, text, text, text, text, text, subscription_tier, uuid, text, text, text, text
) TO service_role;

-- 11. Harden provision_platform_admin with extensions.crypt/gen_salt & audit log (HIGH-05 / DB-02 / LOW-09)
-- Example invocation (run once by DB owner, then rotate password):
--   SELECT public.provision_platform_admin('admin@example.com', '<strong-password>', 'مدير المنصة');
CREATE OR REPLACE FUNCTION public.provision_platform_admin(
  p_email text,
  p_password text,
  p_full_name text DEFAULT 'مدير المنصة'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_existing_role user_role;
  v_norm_email text := lower(trim(p_email));
BEGIN
  IF p_email IS NULL OR position('@' in v_norm_email) < 2 THEN
    RAISE EXCEPTION 'INVALID_EMAIL' USING ERRCODE = '22023';
  END IF;

  IF p_password IS NULL OR length(p_password) < 12 THEN
    RAISE EXCEPTION 'WEAK_PASSWORD' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_user_id FROM auth.users WHERE lower(email) = v_norm_email LIMIT 1;

  IF v_user_id IS NULL THEN
    v_user_id := gen_random_uuid();

    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at,
      raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
    )
    VALUES (
      v_user_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      v_norm_email, extensions.crypt(p_password, extensions.gen_salt('bf')),
      now(), now(), now(),
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'role', 'super_admin'),
      jsonb_build_object('full_name', p_full_name), false, false
    );

    INSERT INTO auth.identities (
      id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
    )
    VALUES (
      gen_random_uuid(), v_user_id, v_norm_email,
      jsonb_build_object('sub', v_user_id::text, 'email', v_norm_email, 'email_verified', true),
      'email', now(), now(), now()
    )
    ON CONFLICT DO NOTHING;
  ELSE
    SELECT u.role INTO v_existing_role FROM public.users u WHERE u.id = v_user_id;
    IF v_existing_role IS NOT NULL AND v_existing_role <> 'super_admin' THEN
      RAISE EXCEPTION 'USER_ROLE_CONFLICT' USING ERRCODE = 'P0008';
    END IF;

    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now()),
        encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
        raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'super_admin'),
        updated_at = now()
    WHERE id = v_user_id;
  END IF;

  INSERT INTO public.users (id, email, full_name, role, status)
  VALUES (v_user_id, v_norm_email, p_full_name, 'super_admin', 'active')
  ON CONFLICT (id) DO UPDATE
    SET role = 'super_admin',
        status = 'active',
        full_name = COALESCE(NULLIF(trim(EXCLUDED.full_name), ''), public.users.full_name),
        email = EXCLUDED.email,
        updated_at = now();

  INSERT INTO public.audit_logs (organization_id, actor_id, action, entity_type, entity_id, metadata, source)
  VALUES (NULL, v_user_id, 'admin.provisioned', 'user', v_user_id, jsonb_build_object('email', v_norm_email), 'database');

  RETURN v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_platform_admin(text, text, text) FROM PUBLIC, anon, authenticated;

-- 12. Audit trigger payment_status completeness & immutability guard (MED-06, MED-12)
CREATE OR REPLACE FUNCTION public.audit_row_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old jsonb := '{}'::jsonb;
  v_new jsonb := '{}'::jsonb;
  v_row jsonb;
  v_fields jsonb;
  v_org uuid;
  v_action text;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;
  IF TG_OP = 'UPDATE' AND (v_old - 'updated_at') = (v_new - 'updated_at') THEN
    RETURN NULL;
  END IF;

  v_row := CASE WHEN TG_OP = 'DELETE' THEN v_old ELSE v_new END;
  v_org := (v_row->>'organization_id')::uuid;
  IF TG_TABLE_NAME = 'organizations' THEN
    v_org := (v_row->>'id')::uuid;
  ELSIF TG_TABLE_NAME IN ('availability', 'availability_exceptions', 'reviews') THEN
    SELECT d.organization_id INTO v_org
    FROM public.doctors d WHERE d.id = (v_row->>'doctor_id')::uuid;
  END IF;
  IF v_org IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v_org) THEN
    v_org := NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(n.key ORDER BY n.key), '[]'::jsonb)
  INTO v_fields
  FROM jsonb_each(v_row) n
  WHERE n.key <> 'updated_at'
    AND (TG_OP <> 'UPDATE' OR n.value IS DISTINCT FROM (v_old->n.key));

  v_action := TG_ARGV[0] || '.' || lower(TG_OP);
  IF TG_TABLE_NAME = 'doctors' AND TG_OP = 'UPDATE' THEN
    IF v_fields <@ '["rating_avg", "reviews_count"]'::jsonb THEN
      v_action := 'doctor.rating_updated';
    ELSIF (v_old->'consultation_fee' IS DISTINCT FROM v_new->'consultation_fee'
      OR v_old->'follow_up_fee' IS DISTINCT FROM v_new->'follow_up_fee') THEN
      v_action := 'doctor.fee_updated';
    END IF;
  ELSIF TG_TABLE_NAME = 'clinics' THEN
    v_action := CASE TG_OP
      WHEN 'INSERT' THEN 'branch.created'
      WHEN 'UPDATE' THEN 'clinic.updated'
      ELSE 'clinic.deleted' END;
  ELSIF TG_TABLE_NAME = 'appointments' THEN
    IF TG_OP = 'UPDATE' AND v_old->'payment_status' IS DISTINCT FROM v_new->'payment_status' THEN
      v_action := CASE v_new->>'payment_status'
        WHEN 'paid_cash' THEN 'payment.cash'
        WHEN 'paid_online' THEN 'payment.online'
        WHEN 'refunded' THEN 'payment.refunded'
        ELSE 'payment.updated' END;
    ELSIF TG_OP = 'UPDATE' AND v_old->'status' IS DISTINCT FROM v_new->'status' THEN
      v_action := 'appointment.' || (v_new->>'status');
    ELSE
      v_action := 'appointment.' || CASE TG_OP
        WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
    END IF;
  ELSIF TG_TABLE_NAME = 'medical_records' THEN
    v_action := CASE WHEN TG_OP = 'DELETE' THEN 'medical.deleted' ELSE 'medical.saved' END;
  ELSIF TG_TABLE_NAME = 'organizations' THEN
    v_action := 'organization.' || CASE TG_OP
      WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
  ELSIF TG_TABLE_NAME = 'organization_members' THEN
    v_action := CASE TG_OP
      WHEN 'INSERT' THEN 'team.member_added'
      WHEN 'UPDATE' THEN 'team.member_updated'
      ELSE 'team.member_removed' END;
  ELSIF TG_TABLE_NAME = 'availability_exceptions' THEN
    v_action := 'exception.' || CASE TG_OP
      WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
  ELSIF TG_TABLE_NAME = 'reviews' THEN
    v_action := 'review.' || CASE TG_OP
      WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
  ELSIF TG_TABLE_NAME = 'subscriptions' THEN
    IF TG_OP <> 'DELETE' AND v_new->>'status' = 'active'
      AND (TG_OP = 'INSERT'
        OR v_old->'tier' IS DISTINCT FROM v_new->'tier'
        OR v_old->'status' IS DISTINCT FROM v_new->'status'
        OR v_old->'current_period_end' IS DISTINCT FROM v_new->'current_period_end') THEN
      v_action := 'subscription.activated';
    ELSE
      v_action := 'subscription.' || CASE TG_OP
        WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
    END IF;
  ELSIF TG_TABLE_NAME = 'billing_requests' THEN
    v_action := CASE TG_OP
      WHEN 'INSERT' THEN 'billing.requested'
      WHEN 'UPDATE' THEN 'billing.' || (v_new->>'status')
      ELSE 'billing.deleted' END;
  END IF;

  INSERT INTO public.audit_logs(
    organization_id, actor_id, action, entity_type, entity_id, metadata, source
  ) VALUES (
    v_org, auth.uid(), v_action, TG_ARGV[0], (v_row->>'id')::uuid,
    jsonb_build_object('operation', TG_OP, 'changed_fields', v_fields), 'database'
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.audit_row_change() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('clinicbook.allow_audit_purge', true) = 'on'
    AND current_user = session_user
    AND pg_has_role(current_user, 'pg_database_owner', 'USAGE') THEN
    IF TG_OP = 'TRUNCATE' THEN RETURN NULL; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'AUDIT_LOG_IMMUTABLE' USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE TRUNCATE ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS prevent_audit_log_row_mutation ON public.audit_logs;
CREATE TRIGGER prevent_audit_log_row_mutation
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

DROP TRIGGER IF EXISTS prevent_audit_log_truncate ON public.audit_logs;
CREATE TRIGGER prevent_audit_log_truncate
  BEFORE TRUNCATE ON public.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- 13. Revoke excessive PUBLIC/anon EXECUTE on legacy helper & trigger functions (MED-07 / DB-08)
REVOKE ALL ON FUNCTION public.current_app_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_appointment(uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_clinical_actor(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.aggregate_doctor_reviews() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_timestamp() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.current_app_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_appointment(uuid, uuid, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_clinical_actor(uuid, uuid) TO authenticated;

-- 14. Case-insensitive uniqueness guards (LOW-04 / DB-18)
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_ci
  ON public.users (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS idx_doctors_license_ci
  ON public.doctors (upper(trim(license_number)))
  WHERE license_number IS NOT NULL AND trim(license_number) <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_license_ci
  ON public.organizations (upper(trim(tax_or_license_number)))
  WHERE tax_or_license_number IS NOT NULL AND trim(tax_or_license_number) <> '';

-- 15. Updated healthcheck RPC reporting latest schema revision (LOW-04 / DB-17)
CREATE OR REPLACE FUNCTION public.healthcheck()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'ok',
      to_regclass('public.appointments') IS NOT NULL
      AND to_regclass('public.medical_records') IS NOT NULL
      AND to_regprocedure('public.save_medical_record_and_complete(uuid,text,text,text,jsonb,date,boolean)') IS NOT NULL
      AND to_regprocedure('public.archive_medical_records()') IS NOT NULL
      AND to_regprocedure('public.create_clinic_atomic(uuid,uuid,text,text,text,text,text)') IS NOT NULL
      AND to_regprocedure('public.mark_appointment_paid_cash(uuid)') IS NOT NULL
      AND to_regprocedure('public.is_encounter_doctor(uuid,uuid)') IS NOT NULL
      AND to_regprocedure('public.run_retention_jobs()') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('public.medical_records')
          AND attname = 'retention_until' AND NOT attisdropped
      ),
    'schema', '20270101000002'
  );
$$;

REVOKE ALL ON FUNCTION public.healthcheck() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.healthcheck() TO service_role;

COMMIT;
