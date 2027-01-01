import 'server-only';
import { randomUUID } from 'node:crypto';
import {
  billingRequestSchema,
  branchSchema,
  doctorFeeSchema,
  notificationSchema,
  settingsSchema,
  teamSchema,
} from '../../action-schemas';
import { cleanDoctorName } from '../../format';
import {
  discardPendingInvitation,
  slugify,
  SupabaseActionError,
  throwTranslatedError,
  type ActionHandler,
} from './types';

export const handleTeam: ActionHandler = async ({ user, serverClient, payload }) => {
  if (user.role !== 'clinic_owner' || !user.organizationId) {
    throw new SupabaseActionError('غير مصرح لك بإدارة فريق العمل.', 403, 'FORBIDDEN');
  }

  const b = teamSchema.parse(payload);
  const normalizedEmail = b.email.trim().toLowerCase();

  const requestedClinicId = b.clinicId?.trim() || undefined;
  if (requestedClinicId) {
    const { data: clinicRecord, error: clinicErr } = await serverClient
      .from('clinics')
      .select('id, organization_id')
      .eq('id', requestedClinicId)
      .maybeSingle();
    if (clinicErr) {
      throwTranslatedError(clinicErr, 'تعذر التحقق من العيادة.');
    }
    if (!clinicRecord || clinicRecord.organization_id !== user.organizationId) {
      throw new SupabaseActionError('العيادة المحددة لا تنتمي إلى مركزك الطبي.', 403, 'FORBIDDEN');
    }
  }
  const targetClinic = requestedClinicId ?? user.clinicId ?? null;

  const trimmedLicense = b.license.trim();
  if (b.role === 'doctor' && trimmedLicense.length < 2) {
    throw new SupabaseActionError('رقم الترخيص الطبي مطلوب.', 422, 'LICENSE_REQUIRED');
  }

  const { data: sub, error: subErr } = await serverClient
    .from('subscriptions')
    .select('tier, max_doctors, status, current_period_end')
    .eq('organization_id', user.organizationId)
    .maybeSingle();

  if (subErr) {
    throwTranslatedError(subErr, 'تعذر التحقق من باقة الاشتراك.');
  }

  // Enforce active subscription before sending an auth invitation email.
  if (
    sub &&
    ((sub.status && !['active', 'trialing'].includes(sub.status)) ||
      (sub.current_period_end && new Date(sub.current_period_end) <= new Date()))
  ) {
    throw new SupabaseActionError('اشتراك المركز غير نشط حالياً.', 403, 'SUBSCRIPTION_INACTIVE');
  }

  const maxDocs = sub?.max_doctors ?? (sub?.tier === 'clinic_pro' ? 10 : 1);

  if (b.role === 'receptionist' && sub?.tier === 'solo_starter') {
    throw new SupabaseActionError(
      'حسابات الاستقبال متاحة في باقة Clinic Pro.',
      422,
      'TIER_RESTRICTION',
    );
  }

  if (b.role === 'doctor') {
    const { count: docCount, error: countErr } = await serverClient
      .from('doctors')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', user.organizationId);

    if (countErr) {
      throwTranslatedError(countErr, 'تعذر التحقق من حد الأطباء.');
    }

    if ((docCount ?? 0) >= maxDocs) {
      throw new SupabaseActionError('وصلت إلى الحد الأقصى للأطباء في باقتك.', 422, 'LIMIT_REACHED');
    }
  }

  // Administrative exception: Checking cross-tenant license/email uniqueness and
  // provisioning auth.users credentials for new staff members requires service-role.
  const { createSupabaseAdmin } = await import('../../supabase/admin');
  const adminClient = createSupabaseAdmin();

  if (b.role === 'doctor') {
    const { data: existingLicense, error: licErr } = await adminClient
      .from('doctors')
      .select('id')
      .ilike('license_number', trimmedLicense)
      .maybeSingle();

    if (licErr) {
      throwTranslatedError(licErr, 'تعذر التحقق من رقم الترخيص الطبي.');
    }
    if (existingLicense) {
      throw new SupabaseActionError('رقم الترخيص الطبي مستخدم مسبقاً.', 409, 'LICENSE_EXISTS');
    }
  }

  const { data: existingUser, error: userLookupErr } = await adminClient
    .from('users')
    .select('id')
    .eq('email', normalizedEmail)
    .maybeSingle();

  if (userLookupErr) {
    throwTranslatedError(userLookupErr, 'تعذر التحقق من البريد الإلكتروني.');
  }
  if (existingUser) {
    throw new SupabaseActionError('البريد الإلكتروني مستخدم مسبقاً.', 409, 'EMAIL_EXISTS');
  }

  let newUserId: string | undefined;
  const adminAuth = adminClient.auth.admin as {
    inviteUserByEmail?: (
      email: string,
      options?: { data?: Record<string, unknown>; redirectTo?: string },
    ) => Promise<{ data: { user: { id: string } | null }; error: { message?: string } | null }>;
    createUser: (attrs: {
      email: string;
      password: string;
      email_confirm: boolean;
      user_metadata: Record<string, unknown>;
    }) => Promise<{
      data: { user: { id: string } | null };
      error: { message?: string } | null;
    }>;
  };

  if (typeof adminAuth.inviteUserByEmail === 'function') {
    const redirectBase = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
    const { data: invited, error: inviteErr } = await adminAuth.inviteUserByEmail(normalizedEmail, {
      data: {
        full_name: b.name,
        invited_by: user.id,
        invitation_purpose: 'team_member',
        organization_id: user.organizationId,
      },
      ...(redirectBase ? { redirectTo: `${redirectBase}/auth/callback` } : {}),
    });
    if (inviteErr || !invited?.user?.id) {
      console.error('[Team Invitation Error]:', inviteErr?.message || 'Missing invited user');
      throw new SupabaseActionError(
        'تعذر إرسال دعوة آمنة إلى عضو الفريق. تحقق من إعدادات البريد ثم أعد المحاولة.',
        502,
        'INVITE_FAILED',
      );
    }
    newUserId = invited.user.id;
  } else {
    if (process.env.NODE_ENV !== 'test' || process.env.ALLOW_TEAM_PASSWORD_FALLBACK !== 'true') {
      throw new SupabaseActionError(
        'خدمة دعوات الفريق غير متاحة في إعدادات المصادقة الحالية.',
        501,
        'INVITE_UNAVAILABLE',
      );
    }
    const { data: authCreated, error: createAuthErr } = await adminAuth.createUser({
      email: normalizedEmail,
      password: randomUUID(),
      email_confirm: true,
      user_metadata: { full_name: b.name },
    });

    if (createAuthErr || !authCreated?.user) {
      throw new SupabaseActionError('تعذر إنشاء حساب العضو الجديد.', 500, 'AUTH_ERROR');
    }
    newUserId = authCreated.user.id;
  }

  const orgId = user.organizationId;
  const rollbackNewMember = async () => {
    if (!newUserId) return;
    await discardPendingInvitation(adminClient, {
      p_user_id: newUserId,
      p_email: normalizedEmail,
      p_actor_id: user.id,
      p_purpose: 'team_member',
      p_org: orgId,
    });
  };

  if (typeof (adminClient as { rpc?: unknown }).rpc !== 'function') {
    await rollbackNewMember();
    throw new SupabaseActionError(
      'ترحيل إضافة أعضاء الفريق الذري غير مطبق على قاعدة البيانات.',
      500,
      'MIGRATION_REQUIRED',
    );
  }

  const { data: provOut, error: provErr } = await adminClient.rpc('provision_team_member_atomic', {
    p_actor_id: user.id,
    p_org_id: orgId,
    p_clinic_id: targetClinic,
    p_new_user_id: newUserId,
    p_email: normalizedEmail,
    p_full_name: b.role === 'doctor' ? cleanDoctorName(b.name) : b.name,
    p_role: b.role,
    p_specialty_name: b.specialty,
    p_fee: b.fee,
    p_license: b.role === 'doctor' ? trimmedLicense : null,
  });

  if (provErr) {
    await rollbackNewMember();
    if (provErr.code === 'PGRST202') {
      throw new SupabaseActionError(
        'ترحيل إضافة أعضاء الفريق الذري غير مطبق على قاعدة البيانات.',
        500,
        'MIGRATION_REQUIRED',
      );
    }
    if (provErr.code === 'P0008') {
      throw new SupabaseActionError(
        'حسابات الاستقبال متاحة في باقة Clinic Pro.',
        422,
        'TIER_RESTRICTION',
      );
    }
    if (provErr.code === 'P0009') {
      throw new SupabaseActionError('وصلت إلى الحد الأقصى للأطباء في باقتك.', 422, 'LIMIT_REACHED');
    }
    throwTranslatedError(provErr, 'تعذر إضافة العضو الجديد ذرياً.');
  }

  const resolvedMemberId = typeof provOut === 'string' ? provOut : null;
  if (!resolvedMemberId) {
    await rollbackNewMember();
    throw new SupabaseActionError(
      'لم تُرجع عملية إضافة عضو الفريق معرّفاً صالحاً.',
      500,
      'DB_ERROR',
    );
  }

  return {
    success: true,
    data: { id: resolvedMemberId, email: normalizedEmail, role: b.role },
  };
};

export const handleBranch: ActionHandler = async ({ user, serverClient, payload }) => {
  if (user.role !== 'clinic_owner' || !user.organizationId) {
    throw new SupabaseActionError('غير مصرح لك بإضافة فروع.', 403, 'FORBIDDEN');
  }

  const b = branchSchema.parse(payload);

  const { data: sub, error: subErr } = await serverClient
    .from('subscriptions')
    .select('tier, max_clinics')
    .eq('organization_id', user.organizationId)
    .maybeSingle();

  if (subErr) throwTranslatedError(subErr, 'تعذر التحقق من باقة الاشتراك.');

  const maxClinics = sub?.max_clinics ?? (sub?.tier === 'clinic_pro' ? 3 : 1);

  const { count: currentClinics, error: countErr } = await serverClient
    .from('clinics')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', user.organizationId);

  if (countErr) throwTranslatedError(countErr, 'تعذر التحقق من عدد الفروع.');

  if ((currentClinics ?? 0) >= maxClinics) {
    throw new SupabaseActionError('وصلت إلى الحد الأقصى للفروع في باقتك.', 422, 'LIMIT_REACHED');
  }

  let cityId: string | null = null;
  const { data: cityAr } = await serverClient
    .from('cities')
    .select('id')
    .eq('name_ar', b.city)
    .limit(1)
    .maybeSingle();
  cityId = cityAr?.id ?? null;

  if (!cityId) {
    const { data: cityEn } = await serverClient
      .from('cities')
      .select('id')
      .eq('name_en', b.city)
      .limit(1)
      .maybeSingle();
    cityId = cityEn?.id ?? null;
  }

  if (!cityId) {
    throw new SupabaseActionError('المدينة المختارة غير مدعومة.', 422, 'INVALID_CITY');
  }

  const slug = `${slugify(b.name) || 'branch'}-${randomUUID().slice(0, 8)}`;

  const { data: branchId, error: rpcErr } = await serverClient.rpc('create_clinic_atomic', {
    p_organization_id: user.organizationId,
    p_city_id: cityId,
    p_name: b.name,
    p_slug: slug,
    p_district: b.district,
    p_address: b.district,
    p_phone: b.phone,
  });

  if (rpcErr) {
    if (rpcErr.code === 'PGRST202') {
      throw new SupabaseActionError(
        'ترحيل إنشاء الفروع الذري غير مطبق على قاعدة البيانات.',
        500,
        'MIGRATION_REQUIRED',
      );
    }
    throwTranslatedError(rpcErr, 'تعذر إنشاء الفرع الجديد.');
  }

  if (typeof branchId !== 'string' || !branchId) {
    throw new SupabaseActionError('تعذر إنشاء الفرع الجديد.', 500, 'DB_ERROR');
  }

  return { success: true, data: { id: branchId } };
};

export const handleDoctorFee: ActionHandler = async ({ user, serverClient, payload }) => {
  if (user.role !== 'clinic_owner' || !user.organizationId) {
    throw new SupabaseActionError('غير مصرح لك بتعديل الرسوم.', 403, 'FORBIDDEN');
  }

  const b = doctorFeeSchema.parse(payload);

  const { data: targetDoc, error: docErr } = await serverClient
    .from('doctors')
    .select('id, organization_id')
    .eq('id', b.id)
    .maybeSingle();

  if (docErr) throwTranslatedError(docErr, 'تعذر التحقق من الطبيب.');
  if (!targetDoc) {
    throw new SupabaseActionError('الطبيب غير موجود.', 404, 'NOT_FOUND');
  }

  if (targetDoc.organization_id !== user.organizationId) {
    throw new SupabaseActionError('غير مصرح لك بتعديل رسوم هذا الطبيب.', 403, 'FORBIDDEN');
  }

  const { data: updatedDocs, error: updErr } = await serverClient
    .from('doctors')
    .update({
      consultation_fee: b.fee,
      follow_up_fee: b.followUpFee,
    })
    .eq('id', b.id)
    .eq('organization_id', user.organizationId)
    .select('id');

  if (updErr) throwTranslatedError(updErr, 'تعذر تحديث الرسوم.');
  if (!updatedDocs || updatedDocs.length === 0) {
    throw new SupabaseActionError('غير مصرح لك بتعديل رسوم هذا الطبيب.', 403, 'FORBIDDEN');
  }

  return { success: true, data: { id: b.id, fee: b.fee, followUpFee: b.followUpFee } };
};

export const handleSettings: ActionHandler = async ({ user, serverClient, payload }) => {
  if (user.role !== 'clinic_owner' || !user.organizationId) {
    throw new SupabaseActionError('غير مصرح لك بتعديل إعدادات المركز.', 403, 'FORBIDDEN');
  }

  const b = settingsSchema.parse(payload);

  const { data: updatedOrgs, error: orgUpdErr } = await serverClient
    .from('organizations')
    .update({ name: b.name })
    .eq('id', user.organizationId)
    .select('id');

  if (orgUpdErr) throwTranslatedError(orgUpdErr, 'تعذر تحديث اسم المركز.');
  if (!updatedOrgs || updatedOrgs.length === 0) {
    throw new SupabaseActionError('غير مصرح لك بتعديل إعدادات المركز.', 403, 'FORBIDDEN');
  }

  // Scope clinic settings update to the owner's primary branch when available.
  const clinicQuery = serverClient
    .from('clinics')
    .update({
      phone: b.phone,
      address: b.address,
      cancel_window_hours: b.cancelHours,
      min_lead_minutes: b.leadMinutes,
      auto_confirm_bookings: b.autoConfirm,
    })
    .eq('organization_id', user.organizationId);
  const scopedQuery = user.clinicId ? clinicQuery.eq('id', user.clinicId) : clinicQuery;
  const { data: updatedClinics, error: clinicUpdErr } = await scopedQuery.select('id');

  if (clinicUpdErr) throwTranslatedError(clinicUpdErr, 'تعذر تحديث إعدادات العيادة.');
  if (!updatedClinics || updatedClinics.length === 0) {
    throw new SupabaseActionError('لم يتم العثور على فرع مرتبط لتحديث إعداداته.', 404, 'NOT_FOUND');
  }

  return { success: true, data: { organizationId: user.organizationId } };
};

export const handleNotification: ActionHandler = async ({ user, serverClient, payload }) => {
  const b = notificationSchema.parse(payload);
  const { data: updatedNotifs, error: notifErr } = await serverClient
    .from('notifications')
    .update({ is_read: true })
    .eq('id', b.id)
    .eq('user_id', user.id)
    .select('id');

  if (notifErr) throwTranslatedError(notifErr, 'تعذر تحديث الإشعار.');
  if (!updatedNotifs || updatedNotifs.length === 0) {
    throw new SupabaseActionError('الإشعار غير موجود.', 404, 'NOT_FOUND');
  }

  return { success: true, data: { id: b.id } };
};

export const handleBillingRequest: ActionHandler = async ({ user, serverClient, payload }) => {
  if (user.role !== 'clinic_owner' || !user.organizationId) {
    throw new SupabaseActionError('غير مصرح لك بطلب ترقية الباقة.', 403, 'FORBIDDEN');
  }

  const b = billingRequestSchema.parse(payload);

  const { data: requestId, error: requestErr } = await serverClient.rpc('request_billing_upgrade', {
    p_org: user.organizationId,
    p_tier: b.tier,
  });
  if (requestErr) {
    if (requestErr.code === '23505') {
      throw new SupabaseActionError('لديك طلب تفعيل قيد المراجعة بالفعل.', 409, 'ALREADY_PENDING');
    }
    if (requestErr.code === 'PGRST202') {
      throw new SupabaseActionError('ترحيل طلبات الفوترة غير مطبق.', 500, 'MIGRATION_REQUIRED');
    }
    throwTranslatedError(requestErr, 'تعذر تسجيل الطلب.');
  }
  if (typeof requestId !== 'string' || !requestId) {
    throw new SupabaseActionError('لم تُرجع عملية الفوترة معرّفاً صالحاً.', 500, 'DB_ERROR');
  }
  return {
    success: true,
    data: { id: requestId, organizationId: user.organizationId, tier: b.tier },
  };
};
