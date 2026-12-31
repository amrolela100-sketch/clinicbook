-- Onboarding asks for the first doctor's specialty and the clinic's street
-- address. Both parameters are optional and default to the previous behaviour:
-- the specialty falls back to the general-medicine row (created if missing) and
-- the address falls back to the district, exactly as before this migration.
-- The function is dropped and recreated because Postgres cannot add parameters
-- in place; the two new ones carry defaults, so every existing 12-argument call
-- still resolves. Grants are re-applied to the same roles.
BEGIN;

DROP FUNCTION IF EXISTS public.onboard_organization_atomic(
  uuid, text, text, text, text, text, text, text, subscription_tier, uuid, text, text
);

CREATE FUNCTION public.onboard_organization_atomic(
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

  SELECT c.id INTO v_city_id FROM public.cities c
  WHERE c.name_ar = trim(p_city_name) OR lower(c.name_en) = lower(trim(p_city_name)) LIMIT 1;
  IF v_city_id IS NULL THEN
    v_city_id := gen_random_uuid();
    INSERT INTO public.cities(id, name_ar, name_en, slug, timezone, is_active)
    VALUES (
      v_city_id, trim(p_city_name), trim(p_city_name) || '-' || substr(v_city_id::text, 1, 6),
      'city-' || substr(v_city_id::text, 1, 8), 'Asia/Damascus', true
    );
  END IF;

  -- Requested specialty first, then general medicine, then any active row, then
  -- create one, so an unknown or omitted name keeps today's behaviour.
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
    v_spec_id := gen_random_uuid();
    INSERT INTO public.specialties(id, name_ar, name_en, slug, icon_name, is_active)
    VALUES (
      v_spec_id, 'الطب العام', 'General Medicine ' || substr(v_spec_id::text, 1, 6),
      'general-' || substr(v_spec_id::text, 1, 8), 'Stethoscope', true
    );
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
    'رعاية أولية واستشارات طبية شاملة.', 25, 15, 'pending', false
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

COMMIT;
