import 'server-only';
import { onboardingSchema } from '../../action-schemas';
import { cleanDoctorName } from '../../format';
import { discardPendingInvitation, SupabaseActionError, type ActionHandler } from './types';

export const handleOnboard: ActionHandler = async ({ user, payload }) => {
  const b = onboardingSchema.parse(payload);

  if (user.role === 'super_admin') {
    throw new SupabaseActionError('غير مصرح لمدير المنصة بإنشاء مركز طبي.', 403, 'FORBIDDEN');
  }
  if (user.organizationId) {
    throw new SupabaseActionError('تم إنشاء المركز مسبقاً.', 409, 'ALREADY_EXISTS');
  }

  // Administrative exception: User has no organization yet; bootstrapping tenant,
  // subscription, and owner role upgrade requires service-role.
  const { createSupabaseAdmin } = await import('../../supabase/admin');
  const adminClient = createSupabaseAdmin();
  const cleanedDoctorName = cleanDoctorName(b.doctorName);
  const normalizedDoctorEmail = b.email.trim().toLowerCase();
  const normalizedOwnerEmail = user.email.trim().toLowerCase();
  const isSeparateDoctorEmail = normalizedDoctorEmail !== normalizedOwnerEmail;

  const adminAuth = adminClient.auth?.admin as
    | {
        inviteUserByEmail?: (
          email: string,
          options?: { data?: Record<string, unknown>; redirectTo?: string },
        ) => Promise<{
          data: { user: { id: string } | null };
          error: { message?: string } | null;
        }>;
      }
    | undefined;

  let dedicatedDoctorId: string | null = null;
  let inviteWarning: { email: string; code: string } | null = null;

  if (isSeparateDoctorEmail) {
    const { data: existingDoctorAccount, error: accountLookupErr } = await adminClient
      .from('users')
      .select('id')
      .eq('email', normalizedDoctorEmail)
      .maybeSingle();
    if (accountLookupErr) {
      throw new SupabaseActionError('تعذر التحقق من بريد الطبيب.', 500, 'DB_ERROR');
    }
    if (existingDoctorAccount) {
      throw new SupabaseActionError('البريد الإلكتروني مستخدم مسبقاً.', 409, 'EMAIL_EXISTS');
    }
    if (typeof adminAuth?.inviteUserByEmail !== 'function') {
      console.error('[Onboard Doctor Invitation Error]: invitations unavailable in auth config');
      inviteWarning = { email: normalizedDoctorEmail, code: 'INVITE_UNAVAILABLE' };
    } else {
      const redirectBase = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
      const { data: invited, error: inviteErr } = await adminAuth.inviteUserByEmail(
        normalizedDoctorEmail,
        {
          data: {
            full_name: cleanedDoctorName,
            invited_by: user.id,
            invitation_purpose: 'clinic_onboarding',
          },
          ...(redirectBase ? { redirectTo: `${redirectBase}/auth/callback` } : {}),
        },
      );
      if (inviteErr || !invited?.user?.id) {
        console.error(
          '[Onboard Doctor Invitation Error]:',
          inviteErr?.message || 'Missing invited user',
        );
        inviteWarning = { email: normalizedDoctorEmail, code: 'INVITE_FAILED' };
      } else {
        dedicatedDoctorId = invited.user.id;
      }
    }
  }

  const cleanupDedicatedDoctorAuth = async () => {
    if (dedicatedDoctorId) {
      await discardPendingInvitation(adminClient, {
        p_user_id: dedicatedDoctorId,
        p_email: normalizedDoctorEmail,
        p_actor_id: user.id,
        p_purpose: 'clinic_onboarding',
        p_org: null,
      });
    }
  };

  if (typeof (adminClient as { rpc?: unknown }).rpc !== 'function') {
    await cleanupDedicatedDoctorAuth();
    throw new SupabaseActionError(
      'ترحيل إنشاء المركز الذري غير مطبق على قاعدة البيانات.',
      500,
      'MIGRATION_REQUIRED',
    );
  }

  const { data: rpcOut, error: rpcErr } = await adminClient.rpc('onboard_organization_atomic', {
    p_owner_id: user.id,
    p_owner_email: normalizedOwnerEmail,
    p_owner_name: user.name || b.name,
    p_org_name: b.name,
    p_city_name: b.city,
    p_district: b.district,
    p_phone: b.phone,
    p_license: b.license,
    p_tier: b.tier,
    p_doctor_user_id: dedicatedDoctorId,
    p_doctor_email: dedicatedDoctorId ? normalizedDoctorEmail : normalizedOwnerEmail,
    p_doctor_name: dedicatedDoctorId ? cleanedDoctorName : user.name || b.name,
    p_specialty_name: b.specialty ?? null,
    p_address: b.address ?? null,
  });

  if (rpcErr) {
    await cleanupDedicatedDoctorAuth();
    if (rpcErr.code === 'PGRST202') {
      throw new SupabaseActionError(
        'ترحيل إنشاء المركز الذري غير مطبق على قاعدة البيانات.',
        500,
        'MIGRATION_REQUIRED',
      );
    }
    if (rpcErr.code === '23505') {
      throw new SupabaseActionError(
        'المركز أو رقم الترخيص الطبي مسجل مسبقاً.',
        409,
        'ALREADY_EXISTS',
      );
    }
    if (rpcErr.code === '42501') {
      throw new SupabaseActionError('غير مصرح بإنشاء المركز.', 403, 'FORBIDDEN');
    }
    if (rpcErr.code === 'P0008') {
      throw new SupabaseActionError(
        'تبدأ التجربة بباقة Starter؛ Pro يتطلب تفعيلًا إداريًا.',
        422,
        'TIER_REQUIRES_APPROVAL',
      );
    }
    if (rpcErr.message?.includes('INVALID_CITY')) {
      throw new SupabaseActionError('المدينة المختارة غير مدعومة.', 422, 'INVALID_CITY');
    }
    console.error('[Onboard RPC Error]:', { code: rpcErr.code });
    throw new SupabaseActionError('تعذر إنشاء المركز الطبي ذرياً.', 500, 'DB_ERROR');
  }

  const row = (Array.isArray(rpcOut) ? rpcOut[0] : rpcOut) as
    { organization_id?: string; clinic_id?: string } | null | undefined;
  if (!row?.organization_id || !row?.clinic_id) {
    await cleanupDedicatedDoctorAuth();
    throw new SupabaseActionError('لم تُرجع عملية إنشاء المركز معرّفات صالحة.', 500, 'DB_ERROR');
  }

  return {
    success: true,
    data: {
      id: row.organization_id,
      clinicId: row.clinic_id,
      ...(inviteWarning ? { inviteWarning } : {}),
    },
  };
};
