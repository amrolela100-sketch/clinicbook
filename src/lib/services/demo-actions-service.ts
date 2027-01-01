import { randomUUID } from 'node:crypto';
import {
  billingRequestSchema,
  branchSchema,
  doctorFeeSchema,
  exceptionSchema,
  medicalSchema,
  notificationSchema,
  onboardingSchema,
  paymentSchema,
  referenceSchema,
  reviewSchema,
  scheduleSchema,
  settingsSchema,
  subscriptionSchema,
  teamSchema,
  transitionSchema,
  verifySchema,
} from '@/lib/action-schemas';
import { createSession } from '@/lib/auth/session';
import { canAccess } from '@/lib/auth/guards';
import { cleanDoctorName } from '@/lib/format';
import { canTransition } from '@/lib/services/appointment-lifecycle';
import type { Organization } from '@/lib/services/booking-service';
import { overlaps } from '@/lib/services/slots-engine';
import type { Doctor, User } from '@/lib/types';

export class DemoActionError extends Error {
  constructor(
    message: string,
    public status = 422,
  ) {
    super(message);
  }
}

function deny(message = 'غير مصرح لك بتنفيذ هذا الإجراء.'): never {
  throw new DemoActionError(message, 403);
}

const DEMO_PORTRAIT_POOL = [
  'doctor-samir.webp',
  'doctor-1.jpg',
  'doctor-5.webp',
  'doctor-4.webp',
  'doctor-2.jpg',
  'doctor-3.webp',
  'doctor-6.webp',
  'doctor-hala.webp',
] as const;

function pickDoctorImage(existingDocs: Doctor[]): string {
  const usedImages = new Set(existingDocs.map((d) => d.image));
  for (const img of DEMO_PORTRAIT_POOL) {
    if (!usedImages.has(img)) return img;
  }
  return DEMO_PORTRAIT_POOL[existingDocs.length % DEMO_PORTRAIT_POOL.length];
}

export async function executeDemoAction(
  user: User | null,
  action: string,
  payload: unknown,
): Promise<{ success: true; data: unknown }> {
  const { all, get, put, appointments, saveAppointment, audit, db, ensureSeed } =
    await import('@/lib/demo-db');
  ensureSeed();

  if (action === 'onboard') {
    if (!user) throw new DemoActionError('يرجى تسجيل الدخول أولاً.', 401);
    if (user.role === 'super_admin') {
      deny('غير مصرح لمدير المنصة بإنشاء مركز طبي.');
    }
    if (user.organizationId) {
      throw new DemoActionError('تم إنشاء المركز مسبقاً.', 409);
    }

    const b = onboardingSchema.parse(payload);
    const normalizedEmail = b.email.trim().toLowerCase();

    const existingUserWithEmail = all<User>('user').find(
      (u) => u.email?.toLowerCase() === normalizedEmail,
    );
    if (existingUserWithEmail && existingUserWithEmail.id !== user.id) {
      throw new DemoActionError('هذا البريد مستخدم بالفعل.', 409);
    }

    const ownerUser = get<User & { passwordHash?: string }>('user', user.id);
    if (!ownerUser) {
      throw new DemoActionError('يرجى تسجيل الدخول أولاً.', 401);
    }

    const ownerId = user.id;
    const ownerName = ownerUser.name || b.name;
    const orgId = randomUUID();
    const doctorId = randomUUID();
    const clinicId = randomUUID();

    db.transaction(() => {
      put('organization', orgId, {
        id: orgId,
        name: b.name,
        city: b.city,
        district: b.district,
        phone: b.phone,
        address: b.address,
        license: b.license,
        tier: b.tier,
        status: 'pending',
        subscriptionStatus: 'trialing',
        periodEnd: new Date(Date.now() + 14 * 86400000).toISOString(),
        cancelHours: 2,
        leadMinutes: 60,
        pendingHours: 12,
        expiryMinutes: 60,
        timezone: 'Asia/Damascus',
      } satisfies Organization);

      // Preserve existing passwordHash when upgrading the owner record.
      put('user', ownerId, {
        ...ownerUser,
        id: ownerId,
        name: ownerName,
        email: ownerUser.email || normalizedEmail,
        organizationId: orgId,
        clinicId,
        role: 'clinic_owner',
      });

      const cleanName = cleanDoctorName(b.doctorName);
      put('doctor', doctorId, {
        id: doctorId,
        name: cleanName,
        organizationId: orgId,
        clinicId,
        clinic: b.name,
        city: b.city,
        district: b.district,
        specialty: b.specialty ?? 'الطب العام',
        fee: 25,
        followUpFee: 15,
        rating: 4.8,
        reviews: 12,
        experience: 10,
        bio: 'طبيب معتمد، رعاية أولية واستشارات طبية شاملة.',
        color: '#e1eeeb',
        image: pickDoctorImage(all<Doctor>('doctor')),
        verified: false,
        license: b.license,
      } satisfies Doctor);

      put('user', doctorId, {
        id: doctorId,
        name: cleanName,
        email: `${doctorId}@clinicbook.demo`,
        organizationId: orgId,
        clinicId,
        role: 'doctor',
      });

      put('verification', orgId, {
        id: orgId,
        name: b.name,
        type: 'مركز طبي',
        city: b.city,
        license: b.license,
        status: 'pending',
        organizationId: orgId,
        doctorId,
      });

      put('schedule', doctorId, []);
      put('branch', clinicId, {
        id: clinicId,
        organizationId: orgId,
        name: 'الفرع الرئيسي',
        city: b.city,
        district: b.district,
        phone: b.phone,
      });
    })();

    const { isSupabaseConfigured } = await import('@/lib/supabase/config');
    if (!isSupabaseConfigured()) {
      await createSession(ownerId);
    }

    return { success: true, data: { id: orgId, clinicId } };
  }

  if (!user) throw new DemoActionError('يرجى تسجيل الدخول.', 401);
  const u: User = user;
  const org = u.organizationId ? get<Organization>('organization', u.organizationId) : undefined;

  let output: unknown = null;

  db.transaction(() => {
    switch (action) {
      case 'transition': {
        const b = transitionSchema.parse(payload);
        const appt = appointments().find((item) => item.id === b.id);
        if (!appt || !canAccess(u, appt, 'appointment')) deny();
        const apptOrg = get<Organization>('organization', appt.organizationId);
        if (!apptOrg) throw new DemoActionError('المؤسسة غير موجودة.', 404);
        const isEncounterDoctor = appt.doctorId === u.id;
        const check = canTransition(
          appt,
          b.status,
          u.role,
          new Date(),
          apptOrg.cancelHours,
          b.reason,
          isEncounterDoctor,
        );
        if (!check.success) throw new DemoActionError(check.error);
        saveAppointment({ ...appt, status: b.status, reason: b.reason });
        audit(u, `appointment.${b.status}`, b.id);
        break;
      }
      case 'payment': {
        const b = paymentSchema.parse(payload);
        const target = appointments().find((x) => x.id === b.id);
        if (!target) deny();
        if (
          !['doctor', 'receptionist', 'clinic_owner'].includes(u.role) ||
          !canAccess(u, target, 'appointment')
        ) {
          deny();
        }
        if (!['confirmed', 'checked_in', 'completed'].includes(target.status)) {
          throw new DemoActionError('لا يمكن تحصيل كشفية موعد غير مؤكد.');
        }
        if (target.payment !== 'unpaid') {
          throw new DemoActionError('الكشفية محصلة مسبقاً.');
        }
        saveAppointment({ ...target, payment: 'paid_cash' });
        audit(u, 'payment.cash', b.id);
        break;
      }
      case 'medical': {
        const b = medicalSchema.parse(payload);
        const target = appointments().find((x) => x.id === b.appointmentId);
        if (!target) deny();
        const isEncounterDoctor = target.doctorId === u.id;
        if (
          (u.role !== 'doctor' && !(u.role === 'clinic_owner' && isEncounterDoctor)) ||
          !canAccess(u, target, 'medical')
        ) {
          deny();
        }
        const check = canTransition(
          target,
          'completed',
          u.role,
          new Date(),
          2,
          '',
          isEncounterDoctor,
        );
        if (!check.success && target.status !== 'completed') {
          throw new DemoActionError(check.error);
        }
        put('medical', b.appointmentId, b);
        if (target.status !== 'completed') saveAppointment({ ...target, status: 'completed' });
        audit(u, 'medical.saved', b.appointmentId);
        break;
      }
      case 'schedule': {
        const b = scheduleSchema.parse(payload);
        const d = get<Doctor>('doctor', b.doctorId);
        if (
          !d ||
          d.organizationId !== u.organizationId ||
          !(u.role === 'clinic_owner' || (u.role === 'doctor' && u.id === d.id))
        ) {
          deny();
        }
        for (const s of b.shifts) {
          if (s.end <= s.start) throw new DemoActionError('يجب أن تكون نهاية الدوام بعد بدايته.');
          if (
            b.shifts.some(
              (t) =>
                t !== s &&
                t.day === s.day &&
                s.active &&
                t.active &&
                t.start < s.end &&
                t.end > s.start,
            )
          ) {
            throw new DemoActionError('يوجد تداخل في فترات الدوام.');
          }
        }
        put('schedule', b.doctorId, b.shifts);
        audit(u, 'schedule.updated', b.doctorId);
        break;
      }
      case 'exception': {
        const b = exceptionSchema.parse(payload);
        const d = get<Doctor>('doctor', b.doctorId);
        if (
          !d ||
          d.organizationId !== u.organizationId ||
          !(u.role === 'clinic_owner' || (u.role === 'doctor' && u.id === d.id))
        ) {
          deny();
        }
        if (b.end <= b.start) throw new DemoActionError('حدد فترة إجازة صالحة.');
        const affected = appointments().filter(
          (a) =>
            a.doctorId === b.doctorId &&
            ['pending', 'confirmed', 'checked_in'].includes(a.status) &&
            overlaps(a, b),
        );
        const id = randomUUID();
        put('exception', id, {
          id,
          ...b,
          organizationId: u.organizationId,
          affected: affected.length,
        });
        audit(u, 'exception.created', id);
        output = { affected: affected.length };
        break;
      }
      case 'team': {
        if (u.role !== 'clinic_owner' || !org || !u.organizationId) deny();
        const b = teamSchema.parse(payload);
        const normalizedEmail = b.email.trim().toLowerCase();
        if (all<User>('user').some((x) => x.email?.toLowerCase() === normalizedEmail)) {
          throw new DemoActionError('البريد الإلكتروني مستخدم مسبقاً.');
        }
        const limit = org.tier === 'enterprise' ? 100000 : org.tier === 'clinic_pro' ? 10 : 1;
        if (
          b.role === 'doctor' &&
          all<Doctor>('doctor').filter((d) => d.organizationId === u.organizationId).length >= limit
        ) {
          throw new DemoActionError('وصلت إلى الحد الأقصى للأطباء في باقتك.');
        }
        if (b.role === 'receptionist' && org.tier === 'solo_starter') {
          throw new DemoActionError('حسابات الاستقبال متاحة في Clinic Pro.');
        }
        const branch = b.clinicId
          ? get<{ organizationId: string }>('branch', b.clinicId)
          : undefined;
        if (b.clinicId && branch?.organizationId !== u.organizationId) deny();
        if (b.role === 'doctor' && b.license.trim().length < 2) {
          throw new DemoActionError('رقم الترخيص الطبي مطلوب.');
        }
        const memberClinic = b.clinicId ?? u.clinicId;
        if (!memberClinic) throw new DemoActionError('الفرع غير محدد.', 422);
        const id = randomUUID();
        put('user', id, {
          id,
          name: b.name,
          email: normalizedEmail,
          role: b.role,
          organizationId: u.organizationId,
          clinicId: memberClinic,
        });
        if (b.role === 'doctor') {
          const cleanName = cleanDoctorName(b.name);
          put('doctor', id, {
            id,
            name: cleanName,
            specialty: b.specialty,
            organizationId: u.organizationId,
            clinicId: memberClinic,
            clinic: org.name,
            city: org.city,
            district: org.district,
            fee: b.fee,
            followUpFee: 15,
            rating: 0,
            reviews: 0,
            experience: 0,
            bio: 'طبيب اختصاصي مسجل ضمن المركز الطبي.',
            color: '#e1eeeb',
            image: pickDoctorImage(all<Doctor>('doctor')),
            verified: false,
            license: b.license,
          } satisfies Doctor);
          put('schedule', id, []);
          put('verification', id, {
            id,
            name: b.name,
            type: 'طبيب اختصاصي',
            city: org.city,
            license: b.license,
            status: 'pending',
            doctorId: id,
            organizationId: u.organizationId,
          });
        }
        audit(u, 'team.member_added', id);
        break;
      }
      case 'branch': {
        if (u.role !== 'clinic_owner' || !org) deny();
        const b = branchSchema.parse(payload);
        const limit = org.tier === 'enterprise' ? 100000 : org.tier === 'clinic_pro' ? 3 : 1;
        if (
          all<{ organizationId: string }>('branch').filter(
            (v) => v.organizationId === u.organizationId,
          ).length >= limit
        ) {
          throw new DemoActionError('وصلت إلى الحد الأقصى للفروع في باقتك.');
        }
        const id = randomUUID();
        put('branch', id, { id, ...b, organizationId: u.organizationId });
        audit(u, 'branch.created', id);
        break;
      }
      case 'doctorFee': {
        if (u.role !== 'clinic_owner') deny();
        const b = doctorFeeSchema.parse(payload);
        const d = get<Doctor>('doctor', b.id);
        if (!d || d.organizationId !== u.organizationId) deny();
        put('doctor', b.id, { ...d, ...b });
        audit(u, 'doctor.fee_updated', b.id);
        break;
      }
      case 'settings': {
        if (u.role !== 'clinic_owner' || !org) deny();
        const b = settingsSchema.parse(payload);
        put('organization', org.id, { ...org, ...b });
        audit(u, 'organization.updated', org.id);
        break;
      }
      case 'review': {
        const b = reviewSchema.parse(payload);
        const appt = appointments().find((item) => item.id === b.appointmentId);
        if (
          !appt ||
          u.role !== 'patient' ||
          appt.patientId !== u.id ||
          appt.status !== 'completed'
        ) {
          deny();
        }
        if (get('review', b.appointmentId)) {
          throw new DemoActionError('سبق أن قيّمت هذه الزيارة.');
        }
        put('review', b.appointmentId, {
          ...b,
          doctorId: appt.doctorId,
          name: u.name,
          createdAt: new Date().toISOString(),
        });
        const d = get<Doctor>('doctor', appt.doctorId);
        if (d) {
          put('doctor', d.id, {
            ...d,
            rating: (d.rating * d.reviews + b.rating) / (d.reviews + 1),
            reviews: d.reviews + 1,
          });
        }
        audit(u, 'review.created', b.appointmentId);
        break;
      }
      case 'notification': {
        const b = notificationSchema.parse(payload);
        const n = get<{ organizationId?: string; userId?: string }>('notification', b.id);
        if (
          !n ||
          !(n.userId === u.id || (u.organizationId && n.organizationId === u.organizationId))
        ) {
          deny();
        }
        put('notification', b.id, { ...n, read: true });
        break;
      }
      case 'billingRequest': {
        if (u.role !== 'clinic_owner' || !org) deny();
        const b = billingRequestSchema.parse(payload);
        const existing = all<{ organizationId: string; status: string }>('billingRequest').find(
          (x) => x.organizationId === u.organizationId && x.status === 'pending',
        );
        if (existing) throw new DemoActionError('لديك طلب تفعيل قيد المراجعة بالفعل.');
        if (org.tier === b.tier && org.subscriptionStatus === 'active') {
          throw new DemoActionError('أنت مشترك بالفعل في هذه الباقة.');
        }
        const id = randomUUID();
        put('billingRequest', id, {
          id,
          ...b,
          organizationId: u.organizationId,
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
        audit(u, 'billing.requested', id);
        break;
      }
      case 'verify': {
        if (u.role !== 'super_admin') deny();
        const b = verifySchema.parse(payload);
        const v = get<{ organizationId?: string; doctorId?: string; license: string }>(
          'verification',
          b.id,
        );
        if (!v) throw new DemoActionError('الطلب غير موجود.');
        if (b.status === 'rejected' && !b.reason.trim()) {
          throw new DemoActionError('سبب الرفض مطلوب.');
        }
        if (b.status === 'approved' && v.license === 'بانتظار تقديم الترخيص') {
          throw new DemoActionError('يجب استكمال الترخيص قبل الاعتماد.');
        }
        put('verification', b.id, { ...v, ...b });
        if (v.organizationId && (!v.doctorId || v.doctorId !== b.id)) {
          const o = get<Organization>('organization', v.organizationId);
          if (o) put('organization', v.organizationId, { ...o, status: b.status });
        }
        if (v.doctorId) {
          const d = get<Doctor>('doctor', v.doctorId);
          if (d) put('doctor', v.doctorId, { ...d, verified: b.status === 'approved' });
        }
        audit(u, 'verification.' + b.status, b.id);
        break;
      }
      case 'subscription': {
        if (u.role !== 'super_admin') deny();
        const b = subscriptionSchema.parse(payload);
        const o = get<Organization>('organization', b.id);
        if (!o) throw new DemoActionError('المؤسسة غير موجودة.');
        put('organization', b.id, {
          ...o,
          tier: b.tier,
          subscriptionStatus: 'active',
          periodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
        });
        for (const r of all<{ id: string; organizationId: string; status: string; tier?: string }>(
          'billingRequest',
        )) {
          if (r.organizationId === b.id && r.status === 'pending' && r.tier === b.tier) {
            put('billingRequest', r.id, { ...r, status: 'approved' });
          }
        }
        audit(u, 'subscription.activated', b.id);
        break;
      }
      case 'reference': {
        if (u.role !== 'super_admin') deny();
        const b = referenceSchema.parse(payload);
        const id = randomUUID();
        put('reference', id, { id, ...b });
        audit(u, 'reference.created', id);
        break;
      }
      default:
        throw new DemoActionError('إجراء غير معروف.', 400);
    }
  }).immediate();

  return { success: true, data: output };
}
