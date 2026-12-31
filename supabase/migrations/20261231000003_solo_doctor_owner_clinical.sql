-- =============================================================================
-- Migration: 20261231000003_solo_doctor_owner_clinical.sql
--
-- Lets a doctor run their practice alone.
--
-- A solo doctor already has a place in the model: onboard_organization_atomic
-- creates a one-doctor organization on solo_starter with the owner as the
-- doctor row. What was missing was permission to do the clinical work. Three
-- places required the role to be exactly 'doctor':
--   * is_clinical_actor(), which backs the medical_records read policy
--   * save_medical_record_and_complete(), the only writer of medical_records
--   * transition_appointment(), for the transitions into 'completed'
-- so a solo owner could be found, booked and paid, and could not open or write
-- a single record of their own encounters.
--
-- The rule added here is deliberately narrow: the actor must be the doctor on
-- THIS appointment and a member of THIS organization. It grants nothing across
-- tenants, and a clinic owner is still not clinical staff for anybody else's
-- appointments. The platform admin remains barred from clinical data entirely,
-- which tests/postgres/verify.ts asserts.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.is_encounter_doctor(
  p_doctor uuid,
  p_org uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND p_doctor = auth.uid()
    AND public.is_org_member(p_org)
    AND public.current_app_role() IN ('doctor', 'clinic_owner');
$$;

REVOKE ALL ON FUNCTION public.is_encounter_doctor(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_encounter_doctor(uuid, uuid) TO authenticated;

-- A solo owner must be able to read back the records they wrote. Writes stay
-- RPC-only: INSERT and UPDATE on medical_records are revoked from authenticated.
DROP POLICY IF EXISTS owner_self_clinical_read ON public.medical_records;
CREATE POLICY owner_self_clinical_read ON public.medical_records
  FOR SELECT TO authenticated
  USING (
    public.current_app_role() = 'clinic_owner'
    AND doctor_id = auth.uid()
    AND public.is_org_member(organization_id)
  );

CREATE OR REPLACE FUNCTION public.transition_appointment(
  p_id uuid,
  p_next appointment_status,
  p_reason text DEFAULT NULL
)
RETURNS appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  a appointments;
  c clinics;
  v_role user_role;
  v_administrative_staff boolean;
  v_clinical_staff boolean;
  v_allowed boolean := false;
BEGIN
  v_role := current_app_role();

  SELECT *
    INTO a
  FROM appointments
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND
    OR v_role IS NULL
    OR NOT can_read_appointment(a.organization_id, a.clinic_id, a.doctor_id, a.patient_id)
  THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM clinics WHERE id = a.clinic_id;
  v_administrative_staff := v_role IN ('doctor', 'receptionist', 'clinic_owner');
  v_clinical_staff := v_role IN ('doctor', 'receptionist');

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

  UPDATE appointments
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

  INSERT INTO audit_logs(organization_id, actor_id, action, entity_type, entity_id)
  VALUES(a.organization_id, auth.uid(), 'appointment.' || p_next::text, 'appointment', a.id);

  RETURN a;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_medical_record_and_complete(
  p_appointment_id uuid,
  p_diagnosis text,
  p_complaint text,
  p_notes text,
  p_prescription jsonb,
  p_follow_up date,
  p_visible boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_appointment public.appointments;
  v_medication jsonb;
BEGIN
  SELECT * INTO v_appointment
  FROM public.appointments
  WHERE id = p_appointment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPOINTMENT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  -- The treating clinician, or the clinic owner when they are themselves the
  -- doctor on this appointment in their own organization (the solo practice).
  IF public.is_encounter_doctor(
    v_appointment.doctor_id, v_appointment.organization_id
  ) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF v_appointment.status NOT IN ('confirmed', 'checked_in', 'completed')
    OR v_appointment.start_at > now() THEN
    RAISE EXCEPTION 'INVALID_ENCOUNTER_STATE' USING ERRCODE = '22023';
  END IF;

  IF p_diagnosis IS NULL OR length(trim(p_diagnosis)) NOT BETWEEN 1 AND 200
    OR length(COALESCE(p_complaint, '')) > 1000
    OR length(COALESCE(p_notes, '')) > 3000
    OR p_visible IS NULL
    OR p_prescription IS NULL
    OR jsonb_typeof(p_prescription) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'INVALID_ENCOUNTER_INPUT' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_prescription) > 20 THEN
    RAISE EXCEPTION 'TOO_MANY_MEDICATIONS' USING ERRCODE = '22023';
  END IF;

  FOR v_medication IN SELECT value FROM jsonb_array_elements(p_prescription)
  LOOP
    IF jsonb_typeof(v_medication) IS DISTINCT FROM 'object'
      OR NOT (v_medication ?& ARRAY['name', 'dose', 'frequency', 'duration'])
      OR jsonb_typeof(v_medication->'name') IS DISTINCT FROM 'string'
      OR jsonb_typeof(v_medication->'dose') IS DISTINCT FROM 'string'
      OR jsonb_typeof(v_medication->'frequency') IS DISTINCT FROM 'string'
      OR jsonb_typeof(v_medication->'duration') IS DISTINCT FROM 'string'
      OR length(trim(v_medication->>'name')) NOT BETWEEN 1 AND 200
      OR length(trim(v_medication->>'dose')) NOT BETWEEN 1 AND 200
      OR length(trim(v_medication->>'frequency')) NOT BETWEEN 1 AND 200
      OR length(trim(v_medication->>'duration')) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'INVALID_MEDICATION' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF v_appointment.status <> 'completed' THEN
    -- Preserve the central role/state/time rules. Any later constraint or
    -- retention failure rolls this transition and its audit events back too.
    PERFORM public.transition_appointment(p_appointment_id, 'completed', NULL);
  END IF;

  INSERT INTO public.medical_records(
    appointment_id, organization_id, doctor_id, patient_id,
    chief_complaint, diagnosis, doctor_notes, prescription_items,
    follow_up_recommended_date, is_visible_to_patient
  ) VALUES (
    v_appointment.id, v_appointment.organization_id,
    v_appointment.doctor_id, v_appointment.patient_id,
    COALESCE(p_complaint, ''), trim(p_diagnosis), COALESCE(p_notes, ''), p_prescription,
    p_follow_up, p_visible
  )
  ON CONFLICT (appointment_id) DO UPDATE SET
    chief_complaint = EXCLUDED.chief_complaint,
    diagnosis = EXCLUDED.diagnosis,
    doctor_notes = EXCLUDED.doctor_notes,
    prescription_items = EXCLUDED.prescription_items,
    follow_up_recommended_date = EXCLUDED.follow_up_recommended_date,
    is_visible_to_patient = EXCLUDED.is_visible_to_patient;
END;
$$;

COMMIT;
