import 'server-only';
import { randomUUID } from 'node:crypto';
import { referenceSchema, subscriptionSchema, verifySchema } from '../../action-schemas';
import { slugify, SupabaseActionError, throwTranslatedError, type ActionHandler } from './types';

export const handleVerify: ActionHandler = async ({ user, payload }) => {
  if (user.role !== 'super_admin') {
    throw new SupabaseActionError('غير مصرح لك باعتماد المؤسسات أو الأطباء.', 403, 'FORBIDDEN');
  }

  const b = verifySchema.parse(payload);

  if (b.status === 'rejected' && !b.reason.trim()) {
    throw new SupabaseActionError('سبب الرفض مطلوب عند رفض الطلب.', 422, 'REASON_REQUIRED');
  }

  // Administrative exception: Cross-tenant clinic and doctor verification by super_admin requires service-role.
  const { createSupabaseAdmin } = await import('../../supabase/admin');
  const adminClient = createSupabaseAdmin();

  const { data: org, error: orgLookupErr } = await adminClient
    .from('organizations')
    .select('id')
    .eq('id', b.id)
    .maybeSingle();
  if (orgLookupErr) throwTranslatedError(orgLookupErr, 'تعذر جلب بيانات المؤسسة.');

  const { data: doc, error: docLookupErr } = await adminClient
    .from('doctors')
    .select('id, organization_id')
    .eq('id', b.id)
    .maybeSingle();
  if (docLookupErr) throwTranslatedError(docLookupErr, 'تعذر جلب بيانات الطبيب.');

  if (!org && !doc) {
    throw new SupabaseActionError('الطلب غير موجود.', 404, 'NOT_FOUND');
  }

  if (org) {
    const { error: orgErr } = await adminClient
      .from('organizations')
      .update({ verification_status: b.status, updated_at: new Date().toISOString() })
      .eq('id', b.id);
    if (orgErr) {
      throwTranslatedError(orgErr, 'تعذر تحديث حالة اعتماد المؤسسة.');
    }
    const listable = b.status === 'approved';
    const { error: doctorsErr } = await adminClient
      .from('doctors')
      .update({ is_listed_publicly: listable, updated_at: new Date().toISOString() })
      .eq('organization_id', b.id)
      .eq('verification_status', 'approved');
    if (doctorsErr) {
      throwTranslatedError(
        doctorsErr,
        listable ? 'تعذر إعادة أطباء المؤسسة إلى البحث.' : 'تعذر إخفاء أطباء المؤسسة من البحث.',
      );
    }
  }

  if (doc) {
    const { error: docErr } = await adminClient
      .from('doctors')
      .update({
        verification_status: b.status,
        rejection_reason: b.status === 'rejected' ? b.reason : null,
        is_listed_publicly: b.status === 'approved',
        updated_at: new Date().toISOString(),
      })
      .eq('id', b.id);
    if (docErr) {
      throwTranslatedError(docErr, 'تعذر تحديث حالة اعتماد الطبيب.');
    }
  }

  const organizationId = org ? b.id : (doc?.organization_id ?? null);
  const { error: auditErr } = await adminClient.from('audit_logs').insert({
    organization_id: organizationId,
    actor_id: user.id,
    action: `verification.${b.status}`,
    source: 'server',
    entity_type: org ? 'organization' : 'doctor',
    entity_id: b.id,
    metadata: { reason: b.reason },
  });
  if (auditErr) {
    console.error('[Verify Audit Error]:', { code: auditErr.code });
  }

  return { success: true, data: { id: b.id, status: b.status } };
};

export const handleSubscription: ActionHandler = async ({ user, payload }) => {
  if (user.role !== 'super_admin') {
    throw new SupabaseActionError('غير مصرح لك بتفعيل الاشتراكات.', 403, 'FORBIDDEN');
  }

  const b = subscriptionSchema.parse(payload);

  // Administrative exception: Platform billing and tier provisioning by super_admin requires service-role.
  const { createSupabaseAdmin } = await import('../../supabase/admin');
  const adminClient = createSupabaseAdmin();

  const { data: org, error: orgErr } = await adminClient
    .from('organizations')
    .select('id')
    .eq('id', b.id)
    .maybeSingle();
  if (orgErr) throwTranslatedError(orgErr, 'تعذر التحقق من المؤسسة.');
  if (!org) {
    throw new SupabaseActionError('المؤسسة غير موجودة.', 404, 'NOT_FOUND');
  }

  const maxDocs = b.tier === 'enterprise' ? 100 : b.tier === 'clinic_pro' ? 10 : 1;
  const maxClinics = b.tier === 'enterprise' ? 100 : b.tier === 'clinic_pro' ? 3 : 1;
  const horizonDays = b.tier === 'enterprise' ? 180 : b.tier === 'clinic_pro' ? 90 : 30;

  const { error: subErr } = await adminClient.from('subscriptions').upsert(
    {
      organization_id: b.id,
      tier: b.tier,
      status: 'active',
      max_doctors: maxDocs,
      max_clinics: maxClinics,
      booking_horizon_days: horizonDays,
      current_period_end: new Date(Date.now() + 30 * 86400000).toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'organization_id' },
  );
  if (subErr) {
    throwTranslatedError(subErr, 'تعذر تفعيل الاشتراك.');
  }

  // Note: billing_requests requires resolved_at when status becomes approved.
  const { error: reqErr } = await adminClient
    .from('billing_requests')
    .update({ status: 'approved', resolved_at: new Date().toISOString() })
    .eq('organization_id', b.id)
    .eq('requested_tier', b.tier)
    .eq('status', 'pending');
  if (reqErr) {
    console.error('[Subscription Billing Request Sync Warning]:', { code: reqErr.code });
  }

  const { error: auditErr } = await adminClient.from('audit_logs').insert({
    organization_id: b.id,
    actor_id: user.id,
    action: 'subscription.activated',
    source: 'server',
    entity_type: 'organization',
    entity_id: b.id,
    metadata: { tier: b.tier },
  });
  if (auditErr) {
    console.error('[Subscription Audit Error]:', { code: auditErr.code });
  }

  return { success: true, data: { id: b.id, tier: b.tier } };
};

export const handleReference: ActionHandler = async ({ user, payload }) => {
  if (user.role !== 'super_admin') {
    throw new SupabaseActionError('غير مصرح لك بإضافة بيانات مرجعية.', 403, 'FORBIDDEN');
  }

  const b = referenceSchema.parse(payload);

  // Administrative exception: Global system dictionary management by super_admin requires service-role.
  const { createSupabaseAdmin } = await import('../../supabase/admin');
  const adminClient = createSupabaseAdmin();

  const refId = randomUUID();
  const slug = slugify(b.name) || refId.slice(0, 8);

  if (b.type === 'city') {
    const { error: cityErr } = await adminClient.from('cities').insert({
      id: refId,
      name_ar: b.name,
      name_en: b.name,
      slug,
      timezone: 'Asia/Damascus',
      is_active: true,
    });
    if (cityErr) {
      throwTranslatedError(cityErr, 'تعذر إضافة المدينة.');
    }
  } else {
    const { error: specErr } = await adminClient.from('specialties').insert({
      id: refId,
      name_ar: b.name,
      name_en: b.name,
      slug,
      icon_name: 'Stethoscope',
      is_active: true,
    });
    if (specErr) {
      throwTranslatedError(specErr, 'تعذر إضافة التخصص الطبي.');
    }
  }

  const { error: auditErr } = await adminClient.from('audit_logs').insert({
    actor_id: user.id,
    action: 'reference.created',
    source: 'server',
    entity_type: b.type,
    entity_id: refId,
  });
  if (auditErr) {
    console.error('[Reference Audit Error]:', { code: auditErr.code });
  }

  return { success: true, data: { id: refId, name: b.name, type: b.type } };
};
