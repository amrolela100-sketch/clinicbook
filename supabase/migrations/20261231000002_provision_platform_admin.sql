-- =============================================================================
-- Migration: 20261231000002_provision_platform_admin.sql
--
-- Creates the platform admin account that the /admin console requires.
--
-- The role has existed in the schema since the first migration (user_role has
-- 'super_admin', the RLS policies and the guards use it, and the console reads
-- super_admin_dashboard_data), but nothing in the product could ever produce
-- one: signup only accepts patient or clinic_owner, and
-- provision_team_member_atomic only accepts doctor or receptionist and refuses
-- to overwrite a super_admin. The console was built, protected and unreachable.
--
-- This function is the missing door. It is idempotent: running it twice for the
-- same address leaves one confirmed account and one profile row.
--
--   SELECT public.provision_platform_admin(
--     'amrolela100+admin@gmail.com',   -- the admin's address
--     '<a strong password>',           -- change it after the first sign-in
--     'مدير المنصة'
--   );
--
-- The password is passed in, never stored here: a migration file is committed,
-- and a committed password is a leaked password. On a fresh database run the
-- call above once, then sign in and rotate the password through the reset flow.
--
-- Scope of the role: organizations, their verification, subscriptions, tiers
-- and platform dictionaries. It deliberately does NOT read clinical data.
-- can_read_appointment() and the medical_records policies never mention
-- super_admin, and canAccess() returns false for it before any other rule, so
-- the admin console can list a clinic but cannot open a patient's record.
-- tests/postgres/verify.ts asserts that, so the boundary is checked rather than
-- assumed.
-- =============================================================================

BEGIN;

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
BEGIN
  IF p_email IS NULL OR position('@' in p_email) < 2 THEN
    RAISE EXCEPTION 'INVALID_EMAIL' USING ERRCODE = '22023';
  END IF;

  IF p_password IS NULL OR length(p_password) < 12 THEN
    RAISE EXCEPTION 'WEAK_PASSWORD' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_user_id FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1;

  IF v_user_id IS NULL THEN
    v_user_id := gen_random_uuid();

    INSERT INTO auth.users (
      id,
      instance_id,
      aud,
      role,
      email,
      encrypted_password,
      email_confirmed_at,
      created_at,
      updated_at,
      raw_app_meta_data,
      raw_user_meta_data,
      is_sso_user,
      is_anonymous
    )
    VALUES (
      v_user_id,
      '00000000-0000-0000-0000-000000000000',
      'authenticated',
      'authenticated',
      lower(trim(p_email)),
      crypt(p_password, gen_salt('bf')),
      now(),
      now(),
      now(),
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'role', 'super_admin'),
      jsonb_build_object('full_name', p_full_name),
      false,
      false
    );

    INSERT INTO auth.identities (
      id,
      user_id,
      provider_id,
      identity_data,
      provider,
      last_sign_in_at,
      created_at,
      updated_at
    )
    VALUES (
      gen_random_uuid(),
      v_user_id,
      lower(trim(p_email)),
      jsonb_build_object('sub', v_user_id::text, 'email', lower(trim(p_email)), 'email_verified', true),
      'email',
      now(),
      now(),
      now()
    )
    ON CONFLICT DO NOTHING;
  ELSE
    UPDATE auth.users
       SET email_confirmed_at = COALESCE(email_confirmed_at, now()),
           encrypted_password = crypt(p_password, gen_salt('bf')),
           raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'super_admin'),
           updated_at = now()
     WHERE id = v_user_id;
  END IF;

  -- The auth trigger already created a patient profile; promote it.
  INSERT INTO public.users (id, email, full_name, role, status)
  VALUES (v_user_id, lower(trim(p_email)), p_full_name, 'super_admin', 'active')
  ON CONFLICT (id) DO UPDATE
    SET role = 'super_admin',
        status = 'active',
        full_name = COALESCE(NULLIF(trim(EXCLUDED.full_name), ''), public.users.full_name),
        email = EXCLUDED.email,
        updated_at = now();

  RETURN v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_platform_admin(text, text, text) FROM PUBLIC, anon, authenticated;

COMMIT;
