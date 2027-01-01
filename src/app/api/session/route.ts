import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import {
  createSession,
  deleteSession,
  isSupabaseConfigured,
  currentUser,
  demoEnabled,
  redirectForUser,
  toSafeUser,
} from '@/lib/auth/session';
import type { User, Role } from '@/lib/types';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import { limitHttpRequest } from '@/lib/http-rate-limit';

const sessionSchema = z.object({
  mode: z.enum(['signin', 'signup', 'reset', 'update-password', 'recover']).optional(),
  accessToken: z.string().min(10).max(4096).optional(),
  refreshToken: z.string().min(4).max(4096).optional(),
  role: z.string().optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  password: z.string().min(6).max(128).optional(),
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().min(7).max(25).optional(),
  intent: z.enum(['patient', 'clinic_owner']).optional(),
});

function resolveAppOrigin(request: Request): string | null {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      return null;
    }
  }
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}

function hashKeyPart(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

/** Translate common Supabase error messages to Arabic. */
function translateAuthError(msg: string): string {
  if (msg.includes('already registered') || msg.includes('already been registered'))
    return 'هذا البريد مسجل بالفعل.';
  if (msg.includes('Invalid login credentials'))
    return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  if (msg.includes('Email not confirmed')) return 'يرجى تأكيد بريدك الإلكتروني أولاً.';
  if (msg.includes('rate limit') || msg.includes('too many requests'))
    return 'محاولات كثيرة جداً. حاول بعد قليل.';
  if (msg.includes('password') && msg.includes('short'))
    return 'كلمة المرور قصيرة جداً (6 أحرف على الأقل).';
  if (msg.includes('not valid JSON') || msg.includes('<!doctype') || msg.includes('<!DOCTYPE'))
    return 'محاولات كثيرة جداً. يرجى المحاولة بعد قليل.';
  if (msg.includes('fetch failed') || msg.includes('ENOTFOUND') || msg.includes('NetworkError'))
    return 'تعذر الاتصال بخادم السحابة (Supabase). يرجى التحقق من إعدادات الربط والإنترنت.';
  return 'تعذر إتمام عملية المصادقة. يرجى التحقق من البيانات والمحاولة مجدداً.';
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = sessionSchema.safeParse(body);

  if (!parsed.success) {
    const rateResponse = await limitHttpRequest(
      request,
      '/api/session:login',
      RATE_LIMIT_CONFIGS.login,
    );
    if (rateResponse) return rateResponse;
    return NextResponse.json(
      { success: false, error: 'بيانات غير صالحة، تحقق من الحقول المطلوبة.' },
      { status: 400 },
    );
  }

  const { mode, role, email, password, fullName, phone, intent, accessToken, refreshToken } =
    parsed.data;
  const isExplicitDemo =
    process.env.NODE_ENV !== 'production' &&
    process.env.CLINICBOOK_MODE === 'demo' &&
    process.env.FORCE_SUPABASE !== 'true';
  const isPureRoleSwitch = Boolean(role) && !email && !password && !fullName && mode !== 'signup';
  if (isPureRoleSwitch && !isExplicitDemo) {
    return NextResponse.json(
      { success: false, code: 'FORBIDDEN', error: 'تجربة الأدوار غير متاحة خارج وضع demo المحلي.' },
      { status: 403 },
    );
  }
  const isPureDemoRoleSwitch = isExplicitDemo && isPureRoleSwitch;
  const rateResponse = await limitHttpRequest(
    request,
    isPureDemoRoleSwitch ? '/api/session:demo-switch' : '/api/session:login',
    isPureDemoRoleSwitch ? RATE_LIMIT_CONFIGS.demoSwitch : RATE_LIMIT_CONFIGS.login,
  );
  if (rateResponse) return rateResponse;
  if (email) {
    const isSignupAction = mode === 'signup' || Boolean(fullName && password);
    const isResetAction = mode === 'reset';
    const accountScope = isResetAction
      ? '/api/session:reset'
      : isSignupAction
        ? '/api/session:signup'
        : '/api/session:signin';
    const accountIdentity = hashKeyPart(email);
    const accountRate = await limitHttpRequest(
      request,
      accountScope,
      RATE_LIMIT_CONFIGS.login,
      accountIdentity,
    );
    if (accountRate) return accountRate;
  }

  // ─── 0. Password reset: ask for a link, then set a new password ───
  if (mode === 'reset') {
    if (!email) {
      return NextResponse.json(
        { success: false, error: 'أدخل بريدك الإلكتروني.' },
        { status: 400 },
      );
    }

    if (demoEnabled() || !isSupabaseConfigured()) {
      return NextResponse.json(
        {
          success: false,
          error: 'استعادة كلمة المرور تحتاج البريد الإلكتروني، وهي غير متاحة في وضع العرض.',
        },
        { status: 503 },
      );
    }

    try {
      const origin = resolveAppOrigin(request);
      if (!origin) {
        return NextResponse.json(
          { success: false, error: 'إعدادات رابط التطبيق غير مكتملة.' },
          { status: 503 },
        );
      }

      const { createSupabaseServer } = await import('@/lib/supabase/server');
      const client = await createSupabaseServer();
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: `${origin}/auth/callback?next=${encodeURIComponent('/reset-password')}`,
      });

      // Supabase reports nothing about whether the address exists, and neither do
      // we: the answer is the same either way so this cannot be used to enumerate
      // accounts. A genuine failure to send is still surfaced.
      if (error && !/not found|invalid/i.test(error.message)) {
        console.error('Supabase password reset error:', error.message);
        return NextResponse.json(
          { success: false, error: 'تعذر إرسال رابط الاستعادة الآن. حاول بعد قليل.' },
          { status: 503 },
        );
      }

      return NextResponse.json({
        success: true,
        message: 'إذا كان هذا البريد مسجلاً، وصلك رابط لإعادة تعيين كلمة المرور.',
      });
    } catch (e) {
      console.error('Supabase password reset error:', e);
      return NextResponse.json(
        { success: false, error: 'تعذر إرسال رابط الاستعادة الآن. حاول بعد قليل.' },
        { status: 503 },
      );
    }
  }

  // A recovery link carries its tokens in the URL fragment, which never reaches
  // the server. The reset page posts them here so they become a real session
  // before it offers to save a new password.
  if (mode === 'recover') {
    if (demoEnabled() || !isSupabaseConfigured()) {
      return NextResponse.json(
        { success: false, error: 'استعادة كلمة المرور غير متاحة في وضع العرض.' },
        { status: 503 },
      );
    }
    if (!accessToken || !refreshToken) {
      return NextResponse.json(
        { success: false, error: 'رابط الاستعادة غير مكتمل. اطلب رابطاً جديداً.' },
        { status: 400 },
      );
    }
    try {
      const { createSupabaseServer } = await import('@/lib/supabase/server');
      const client = await createSupabaseServer();
      const { error } = await client.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) {
        return NextResponse.json(
          { success: false, error: 'انتهت صلاحية الرابط. اطلب رابط استعادة جديداً.' },
          { status: 401 },
        );
      }
      return NextResponse.json({ success: true });
    } catch (e) {
      console.error('Supabase recovery session error:', e);
      return NextResponse.json(
        { success: false, error: 'تعذر فتح رابط الاستعادة الآن. حاول بعد قليل.' },
        { status: 503 },
      );
    }
  }

  if (mode === 'update-password') {
    if (!password) {
      return NextResponse.json(
        { success: false, error: 'أدخل كلمة المرور الجديدة.' },
        { status: 400 },
      );
    }

    if (demoEnabled() || !isSupabaseConfigured()) {
      return NextResponse.json(
        { success: false, error: 'تغيير كلمة المرور غير متاح في وضع العرض.' },
        { status: 503 },
      );
    }

    try {
      const { createSupabaseServer } = await import('@/lib/supabase/server');
      const client = await createSupabaseServer();
      const {
        data: { user: authUser },
      } = await client.auth.getUser();

      if (!authUser) {
        return NextResponse.json(
          { success: false, error: 'انتهت صلاحية الرابط. اطلب رابط استعادة جديداً.' },
          { status: 401 },
        );
      }

      const { error } = await client.auth.updateUser({ password });
      if (error) {
        return NextResponse.json(
          { success: false, error: translateAuthError(error.message) },
          { status: 422 },
        );
      }

      const user = await currentUser();
      return NextResponse.json({
        success: true,
        message: 'تم تحديث كلمة المرور.',
        redirectTo: user ? redirectForUser(user) : '/login',
      });
    } catch (e) {
      console.error('Supabase password update error:', e);
      return NextResponse.json(
        { success: false, error: 'تعذر تحديث كلمة المرور الآن. حاول بعد قليل.' },
        { status: 503 },
      );
    }
  }

  // ─── 1. Sign Up ────────────────────────────────────────────
  if (mode === 'signup' || (fullName && email && password)) {
    if (!fullName || !email || !password) {
      return NextResponse.json(
        { success: false, error: 'الاسم الكامل، البريد، وكلمة المرور مطلوبة.' },
        { status: 400 },
      );
    }

    const effectiveIntent = intent ?? 'patient';

    if (!demoEnabled() && isSupabaseConfigured()) {
      try {
        const { createSupabaseServer } = await import('@/lib/supabase/server');
        const client = await createSupabaseServer();
        const origin = resolveAppOrigin(request);
        if (!origin) {
          return NextResponse.json(
            { success: false, error: 'إعدادات رابط التطبيق غير مكتملة.' },
            { status: 503 },
          );
        }

        const callbackTarget =
          effectiveIntent === 'clinic_owner'
            ? `${origin}/auth/callback?next=${encodeURIComponent('/register-clinic?onboarding=1')}`
            : `${origin}/auth/callback`;

        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName, phone: phone ?? '' },
            emailRedirectTo: callbackTarget,
          },
        });

        if (error) {
          // Supabase's own sender allows two messages an hour, and every signup
          // with email confirmation on spends one. When that cap is hit the person
          // cannot do anything about "try again later", so say what happened, that
          // no account was created, and what actually works.
          if (/email rate limit|rate limit exceeded|too many requests/i.test(error.message)) {
            return NextResponse.json(
              {
                success: false,
                code: 'EMAIL_RATE_LIMIT',
                error:
                  'لم نتمكن من إرسال رسالة تأكيد الحساب: وصلنا حد الرسائل المسموح لهذه الساعة. لم يُنشأ حسابك. حاول بعد نحو ساعة، أو اطلب من عيادتك أن ترسل لك دعوة (الدعوات لا تمر بهذا الحد)، أو استخدم «نسيت كلمة المرور» إن كان لديك حساب سابق.',
              },
              { status: 422 },
            );
          }
          return NextResponse.json(
            { success: false, error: translateAuthError(error.message) },
            { status: 422 },
          );
        }

        // Supabase returns an obfuscated user with empty identities[] when the email
        // already exists. Never call admin upsert or updateUserById in that case, or
        // an unauthenticated signup could overwrite an existing account's profile/role.
        if (
          !data.user ||
          (Array.isArray(data.user.identities) && data.user.identities.length === 0)
        ) {
          return NextResponse.json({
            success: true,
            needsConfirmation: true,
            error: 'إذا كان البريد غير مسجل مسبقاً، فسيصلك رابط التأكيد إلى بريدك الإلكتروني.',
          });
        }

        // The profile row and the immutable app_metadata role must be written on
        // BOTH signup endings. Writing them only after the confirmation branch is
        // what made a clinic owner come out of signup as a patient: with email
        // confirmation on there is no session yet, so the branch returned first and
        // the trigger's default role ('patient') was the one that stuck.
        const userId = data.user.id;
        const userRole: Role = effectiveIntent === 'clinic_owner' ? 'clinic_owner' : 'patient';
        let profileReady = false;
        try {
          const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
          const admin = createSupabaseAdmin();
          const { error: syncErr } = await admin.from('users').upsert({
            id: userId,
            email,
            full_name: fullName,
            phone: phone ?? null,
            role: userRole,
            status: 'active',
          });
          if (syncErr) throw new Error(syncErr.message);
          const adminAuth = admin.auth?.admin as
            | {
                updateUserById?: (
                  id: string,
                  attrs: { app_metadata: Record<string, unknown> },
                ) => Promise<{ error?: { message?: string } | null } | undefined>;
              }
            | undefined;
          if (typeof adminAuth?.updateUserById === 'function') {
            const { error: metaErr } = (await adminAuth.updateUserById(userId, {
              app_metadata: { role: userRole },
            })) ?? { error: null };
            if (metaErr) throw new Error(metaErr.message ?? 'app_metadata update failed');
          }
          profileReady = true;
        } catch (err) {
          console.error('Supabase signup public.users sync error:', err);
        }

        // A half-created account is never reported as success: the account exists in
        // auth, but without its profile row the person cannot use the product.
        if (!profileReady) {
          return NextResponse.json(
            {
              success: false,
              accountCreated: true,
              error:
                'تم إنشاء الحساب لكن تعذر تجهيز الملف الشخصي. حاول تسجيل الدخول بعد قليل، وإن تكرر الخطأ تواصل مع الدعم.',
            },
            { status: 500 },
          );
        }

        // Email confirmation required (no session returned yet)
        if (!data.session) {
          return NextResponse.json({
            success: true,
            needsConfirmation: true,
            error: 'تم إرسال رابط التأكيد إلى بريدك الإلكتروني.',
          });
        }

        const user: User = { id: userId, name: fullName, email, role: userRole };
        return NextResponse.json({
          success: true,
          data: user,
          redirectTo: redirectForUser(user),
        });
      } catch (e) {
        console.error('Supabase signup error:', e);
        return NextResponse.json(
          { success: false, error: 'تعذر إنشاء الحساب في السحابة.' },
          { status: 500 },
        );
      }
    }

    // Fallback: SQLite demo (only when demoEnabled)
    if (!demoEnabled()) {
      return NextResponse.json(
        { success: false, error: 'خدمة المصادقة السحابية غير مهيأة.' },
        { status: 500 },
      );
    }

    const { all, put } = await import('@/lib/demo-db');
    const existing = all<User>('user').find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (existing) {
      return NextResponse.json(
        { success: false, error: 'هذا البريد مسجل بالفعل.' },
        { status: 409 },
      );
    }

    const { hashPassword } = await import('@/lib/auth/password');
    const id = randomUUID();
    const userRole: Role = effectiveIntent === 'clinic_owner' ? 'clinic_owner' : 'patient';
    const passwordHash = await hashPassword(password);

    put('user', id, {
      id,
      name: fullName,
      email,
      role: userRole,
      phone: phone ?? undefined,
      passwordHash,
    });

    await createSession(id);
    const user: User = { id, name: fullName, email, role: userRole };
    return NextResponse.json({ success: true, data: user, redirectTo: redirectForUser(user) });
  }

  // ─── 2. Sign In (email + password) ─────────────────────────
  if (email && password) {
    if (!demoEnabled() && isSupabaseConfigured()) {
      try {
        const { createSupabaseServer } = await import('@/lib/supabase/server');
        const client = await createSupabaseServer();
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) {
          return NextResponse.json(
            { success: false, error: translateAuthError(error.message) },
            { status: 401 },
          );
        }

        // Supabase cookies are set via the server client — read user
        const user = await currentUser();
        if (!user) {
          return NextResponse.json(
            { success: false, error: 'تعذر جلب بيانات المستخدم بعد الدخول.' },
            { status: 500 },
          );
        }

        return NextResponse.json({
          success: true,
          data: user,
          redirectTo: redirectForUser(user),
        });
      } catch (e) {
        console.error('Supabase signIn error:', e);
        return NextResponse.json(
          { success: false, error: 'تعذر الاتصال بخدمة المصادقة.' },
          { status: 500 },
        );
      }
    }

    // Fallback: SQLite demo (only when demoEnabled)
    if (!demoEnabled()) {
      return NextResponse.json(
        { success: false, error: 'خدمة المصادقة السحابية غير مهيأة.' },
        { status: 500 },
      );
    }

    const { all, put } = await import('@/lib/demo-db');
    const { verifyPassword, hashPassword } = await import('@/lib/auth/password');

    const existing = all<User & { passwordHash?: string }>('user').find(
      (u) => u.email?.toLowerCase() === email.toLowerCase(),
    );

    if (!existing || !existing.passwordHash) {
      return NextResponse.json(
        { success: false, error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' },
        { status: 401 },
      );
    }

    const verification = await verifyPassword(password, existing.passwordHash);

    if (!verification.valid) {
      return NextResponse.json(
        { success: false, error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' },
        { status: 401 },
      );
    }

    // Lazy migration: upgrade legacy SHA-256 hash to scrypt on successful login
    if (verification.needsUpgrade) {
      existing.passwordHash = await hashPassword(password);
      put('user', existing.id, existing);
    }

    await createSession(existing.id);
    const user: User = {
      id: existing.id,
      name: existing.name,
      email: existing.email,
      role: existing.role,
      organizationId: existing.organizationId,
      clinicId: existing.clinicId,
    };

    return NextResponse.json({
      success: true,
      data: user,
      redirectTo: redirectForUser(user),
    });
  }

  // ─── 3. Quick Role Preview (demo only) ──────────────────────
  if (role) {
    if (!isExplicitDemo || !demoEnabled()) {
      return NextResponse.json(
        {
          success: false,
          error: 'تسجيل الدخول السريع غير متاح في بيئة الإنتاج.',
          code: 'FORBIDDEN',
        },
        { status: 403 },
      );
    }

    if (isSupabaseConfigured()) {
      try {
        const { createSupabaseServer } = await import('@/lib/supabase/server');
        const client = await createSupabaseServer();
        // Sign out any active Supabase session so SQLite demo user takes priority
        await client.auth.signOut();
      } catch (err) {
        console.warn('Supabase signOut before demo switch failed:', err);
      }
    }

    // Use SQLite demo users
    const { roles } = await import('@/lib/demo-db');
    const user = roles.find((u) => u.role === role);
    if (!user)
      return NextResponse.json({ success: false, error: 'الدور غير متاح.' }, { status: 400 });

    await createSession(user.id);
    return NextResponse.json({ success: true, data: toSafeUser(user) });
  }

  return NextResponse.json(
    { success: false, error: 'حدد البريد الإلكتروني وكلمة المرور أو الدور المطلوب.' },
    { status: 400 },
  );
}

export async function DELETE(request: Request) {
  const rateResponse = await limitHttpRequest(
    request,
    '/api/session:logout',
    RATE_LIMIT_CONFIGS.login,
  );
  if (rateResponse) return rateResponse;
  await deleteSession();
  return NextResponse.json({ success: true });
}
