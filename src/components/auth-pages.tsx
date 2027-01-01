'use client';
import Link from 'next/link';
import Image from 'next/image';
import { useState, useEffect, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  UserRound,
  Stethoscope,
  ShieldCheck,
  Check,
  Mail,
  LockKeyhole,
  UsersRound,
  LoaderCircle,
  Phone,
  Eye,
  EyeOff,
  ArrowUpLeft,
} from 'lucide-react';
import { useApp } from './app-provider';
import { Logo, Field } from './shared';
import { Button } from './ui/button';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function resolveRedirectNotice(nextPath: string | undefined): string | null {
  if (!nextPath) return null;
  if (nextPath.startsWith('/admin'))
    return 'سجّل الدخول بحساب مدير المنصة للمتابعة إلى لوحة الإدارة.';
  if (nextPath.startsWith('/workspace')) return 'سجّل الدخول للمتابعة إلى مساحة عمل العيادة.';
  if (nextPath.startsWith('/my-appointments')) return 'سجّل الدخول لعرض مواعيدك وإدارتها.';
  if (nextPath.startsWith('/account')) return 'سجّل الدخول لعرض بيانات حسابك.';
  return null;
}

function AuthLayout({
  backHref,
  backLabel,
  children,
}: {
  backHref: string;
  backLabel: string;
  children: React.ReactNode;
}) {
  return (
    <div className="auth-layout">
      <div className="auth-form-side">
        <Link className="auth-back" href={backHref}>
          <ArrowRight size={17} />
          {backLabel}
        </Link>
        <div className="auth-form-wrap auth-box">
          <Logo />
          {children}
        </div>
      </div>
      <div className="auth-art-side" aria-hidden="true">
        <Image
          src="/images/care-editorial.jpg"
          alt=""
          width={500}
          height={516}
          sizes="(max-width: 900px) 0px, 50vw"
        />
        <div className="auth-art-overlay">
          <span>أكثر من مجرد موعد.</span>
          <h2>
            تفاصيل أقل.
            <br />
            وقت أكثر للرعاية.
          </h2>
          <p>
            مساحة تجمع الطبيب والمريض،
            <br />
            وتترك للاهتمام الإنساني المساحة الأكبر.
          </p>
        </div>
      </div>
    </div>
  );
}

export function Login({ demoMode = false }: { demoMode?: boolean }) {
  const {
    login,
    signup,
    requestPasswordReset,
    loginError,
    clearLoginError,
    signupError,
    clearSignupError,
    signupConfirmation,
    clearSignupConfirmation,
  } = useApp();
  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState('');
  const [nextParam, setNextParam] = useState<string | undefined>(undefined);
  const [callbackError, setCallbackError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search);
      const raw = p.get('next');
      if (raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) {
        setNextParam(raw);
      }
      if (p.get('error') === 'auth') {
        setCallbackError(
          'تعذر إتمام التحقق من الرابط أو انتهت صلاحيته. سجّل الدخول أو اطلب رابطاً جديداً.',
        );
      }
    }
  }, []);

  // Sign In fields
  const [signInEmail, setSignInEmail] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [showSignInPassword, setShowSignInPassword] = useState(false);

  // Sign Up fields
  const [fullName, setFullName] = useState('');
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpPhone, setSignUpPhone] = useState('');
  // What the chosen role actually needs beyond an account.
  const [signUpClinicName, setSignUpClinicName] = useState('');
  const [signUpSpecialty, setSignUpSpecialty] = useState('الطب العام');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [signUpConfirmPassword, setSignUpConfirmPassword] = useState('');
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [showSignUpConfirmPassword, setShowSignUpConfirmPassword] = useState(false);
  const [signUpRole, setSignUpRole] = useState<'patient' | 'clinic_owner' | 'solo_doctor'>(
    'patient',
  );
  const [signInErrors, setSignInErrors] = useState<{ email?: string; password?: string }>({});
  // Password reset request (email only; the link does the rest)
  const [resetEmail, setResetEmail] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [resetError, setResetError] = useState('');
  const [signUpErrors, setSignUpErrors] = useState<{
    fullName?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
    phone?: string;
    clinicName?: string;
  }>({});

  function switchMode(nextMode: 'signin' | 'signup' | 'reset') {
    setMode(nextMode);
    setSignInErrors({});
    setSignUpErrors({});
    setResetError('');
    setCallbackError(null);
    clearLoginError();
    clearSignupError();
    clearSignupConfirmation();
  }

  // A clinic owner arriving from a "register your clinic" call to action starts
  // on the clinic sign-up form instead of the sign-in tab.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'signup') setMode('signup');
    if (params.get('role') === 'clinic_owner') setSignUpRole('clinic_owner');
  }, []);

  async function handleSignIn(e: FormEvent) {
    e.preventDefault();
    const email = signInEmail.trim();
    const errors: { email?: string; password?: string } = {};
    if (!email) errors.email = 'أدخل بريدك الإلكتروني.';
    else if (!EMAIL_PATTERN.test(email)) errors.email = 'صيغة البريد الإلكتروني غير صحيحة.';
    if (!signInPassword) errors.password = 'أدخل كلمة المرور.';
    setSignInErrors(errors);
    if (errors.email || errors.password) return;
    setCallbackError(null);
    setBusy(true);
    try {
      await login({ email: signInEmail.trim(), password: signInPassword }, nextParam);
    } finally {
      setBusy(false);
    }
  }

  async function handleResetRequest(e: FormEvent) {
    e.preventDefault();
    const email = resetEmail.trim();
    if (!EMAIL_PATTERN.test(email)) {
      setResetError('أدخل بريدك الإلكتروني بشكل صحيح.');
      return;
    }
    setResetError('');
    setBusy(true);
    try {
      const ok = await requestPasswordReset(email);
      if (ok) setResetSent(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignUp(e: FormEvent) {
    e.preventDefault();
    const email = signUpEmail.trim();
    const errors: {
      fullName?: string;
      email?: string;
      password?: string;
      confirmPassword?: string;
      phone?: string;
      clinicName?: string;
    } = {};
    if (!fullName.trim()) errors.fullName = 'أدخل اسمك الكامل.';
    if (!email) errors.email = 'أدخل بريدك الإلكتروني.';
    else if (!EMAIL_PATTERN.test(email)) errors.email = 'صيغة البريد الإلكتروني غير صحيحة.';
    if (!signUpPassword) errors.password = 'أدخل كلمة المرور.';
    else if (signUpPassword.length < 6)
      errors.password = 'كلمة المرور يجب أن تكون 6 خانات على الأقل.';
    if (!signUpConfirmPassword) errors.confirmPassword = 'أكّد كلمة المرور.';
    else if (signUpPassword !== signUpConfirmPassword)
      errors.confirmPassword = 'كلمتا المرور غير متطابقتين.';
    // A clinic or a doctor is reached by phone for their bookings; a patient is not.
    if (signUpRole !== 'patient' && signUpPhone.trim().length < 7)
      errors.phone = 'رقم الهاتف مطلوب ليصلك الحجز والتنبيهات.';
    if (signUpRole === 'clinic_owner' && signUpClinicName.trim().length < 2)
      errors.clinicName = 'أدخل اسم المركز أو العيادة.';
    setSignUpErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    try {
      await signup(
        {
          fullName: fullName.trim(),
          email,
          password: signUpPassword,
          phone: signUpPhone.trim() || undefined,
          intent: signUpRole === 'patient' ? 'patient' : 'clinic_owner',
        },
        signUpRole === 'clinic_owner'
          ? `/register-clinic?onboarding=1&clinic=${encodeURIComponent(signUpClinicName.trim())}&phone=${encodeURIComponent(signUpPhone.trim())}`
          : signUpRole === 'solo_doctor'
            ? `/register-clinic?onboarding=1&solo=1&specialty=${encodeURIComponent(signUpSpecialty)}&phone=${encodeURIComponent(signUpPhone.trim())}`
            : nextParam,
      );
    } finally {
      setBusy(false);
    }
  }

  const redirectNotice = mode === 'signin' ? resolveRedirectNotice(nextParam) : null;

  return (
    <AuthLayout backHref="/" backLabel="العودة للرئيسية">
      {mode !== 'reset' && (
        <div className="auth-tab-group" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            className={`auth-tab-btn ${mode === 'signin' ? 'active' : ''}`}
            onClick={() => switchMode('signin')}
          >
            تسجيل الدخول
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className={`auth-tab-btn ${mode === 'signup' ? 'active' : ''}`}
            onClick={() => switchMode('signup')}
          >
            حساب جديد
          </button>
        </div>
      )}

      {callbackError && (
        <div className="auth-alert" role="alert">
          <p>{callbackError}</p>
        </div>
      )}

      {redirectNotice && !callbackError && (
        <div className="auth-notice" role="status">
          <p>{redirectNotice}</p>
        </div>
      )}

      {mode === 'reset' ? (
        <>
          <span className="eyebrow">استعادة الوصول</span>
          <h1>
            نرجعك
            <br />
            إلى حسابك.
          </h1>
          <p>أدخل بريدك الإلكتروني ونرسل لك رابطًا لتعيين كلمة مرور جديدة.</p>

          {resetSent ? (
            <div className="auth-confirmation" role="status">
              <Check size={20} />
              <p>
                إذا كان هذا البريد مسجلًا، وصلك رابط لإعادة تعيين كلمة المرور. افتح الرابط من بريدك،
                ثم عيّن كلمة مرور جديدة.
              </p>
            </div>
          ) : (
            <form onSubmit={handleResetRequest} noValidate>
              <Field label="البريد الإلكتروني">
                <div className="input-icon" dir="ltr">
                  <Mail size={18} />
                  <input
                    id="reset-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      if (resetError) setResetError('');
                    }}
                    placeholder="you@example.com"
                    dir="ltr"
                    aria-invalid={Boolean(resetError)}
                    aria-describedby={resetError ? 'reset-email-error' : undefined}
                  />
                </div>
                {resetError && (
                  <small className="field-error" id="reset-email-error" role="alert">
                    {resetError}
                  </small>
                )}
              </Field>
              <Button className="full-width" variant="default" type="submit" disabled={busy}>
                {busy ? <LoaderCircle className="spin" size={17} /> : <Mail size={17} />}
                {busy ? 'جارٍ الإرسال...' : 'أرسل رابط الاستعادة'}
              </Button>
            </form>
          )}

          <button
            type="button"
            className="text-link auth-secondary-action"
            onClick={() => switchMode('signin')}
          >
            العودة إلى تسجيل الدخول
          </button>
        </>
      ) : mode === 'signin' ? (
        <>
          <span className="eyebrow">سعداء بعودتك</span>
          <h1>
            مكانك هنا.
            <br />
            ورعايتك تبدأ من هنا.
          </h1>
          <p>سجّل الدخول إلى حسابك أو استكشف مساحات العمل.</p>

          {loginError && (
            <div className="auth-alert" role="alert">
              <p>{loginError}</p>
            </div>
          )}

          <form onSubmit={handleSignIn} noValidate>
            <Field label="البريد الإلكتروني">
              <div className="input-icon" dir="ltr">
                <Mail size={18} />
                <input
                  id="signin-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={signInEmail}
                  onChange={(e) => {
                    setSignInEmail(e.target.value);
                    if (signInErrors.email)
                      setSignInErrors((prev) => ({ ...prev, email: undefined }));
                  }}
                  placeholder="you@example.com"
                  dir="ltr"
                  aria-invalid={Boolean(signInErrors.email)}
                  aria-describedby={signInErrors.email ? 'signin-email-error' : undefined}
                />
              </div>
              {signInErrors.email && (
                <small className="field-error" id="signin-email-error" role="alert">
                  {signInErrors.email}
                </small>
              )}
            </Field>
            <Field label="كلمة المرور">
              <div className="input-icon" dir="ltr">
                <LockKeyhole size={18} />
                <input
                  id="signin-password"
                  type={showSignInPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={signInPassword}
                  onChange={(e) => {
                    setSignInPassword(e.target.value);
                    if (signInErrors.password)
                      setSignInErrors((prev) => ({ ...prev, password: undefined }));
                  }}
                  placeholder="••••••••"
                  dir="ltr"
                  aria-invalid={Boolean(signInErrors.password)}
                  aria-describedby={signInErrors.password ? 'signin-password-error' : undefined}
                />
                <button
                  type="button"
                  className="input-end-action"
                  onClick={() => setShowSignInPassword((v) => !v)}
                  aria-label={showSignInPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                >
                  {showSignInPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {signInErrors.password && (
                <small className="field-error" id="signin-password-error" role="alert">
                  {signInErrors.password}
                </small>
              )}
            </Field>
            <Button className="full-width" variant="default" type="submit" disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={17} /> : <ArrowLeft size={17} />}
              {busy ? 'جارٍ تسجيل الدخول...' : 'تسجيل الدخول'}
            </Button>
            <button
              type="button"
              className="text-link auth-secondary-action"
              onClick={() => {
                setResetEmail(signInEmail);
                setResetSent(false);
                switchMode('reset');
              }}
            >
              نسيت كلمة المرور؟
            </button>
          </form>
        </>
      ) : (
        <>
          <span className="eyebrow">انضم إلى كلينك بوك</span>
          <h1>
            رعايتك الصحية،
            <br />
            تبدأ من حسابك.
          </h1>
          <p>
            {signUpRole === 'clinic_owner'
              ? 'أنشئ حسابك، ثم نجهّز ملف المركز.'
              : signUpRole === 'solo_doctor'
                ? 'أنشئ حسابك، ثم نجهّز عيادتك الخاصة.'
                : 'أنشئ حسابك لإدارة مواعيدك وسجلاتك الطبية.'}
          </p>

          <form onSubmit={handleSignUp} noValidate>
            <div className="auth-role-grid" role="radiogroup" aria-label="نوع الحساب">
              <button
                type="button"
                role="radio"
                aria-checked={signUpRole === 'patient'}
                className={signUpRole === 'patient' ? 'selected' : ''}
                onClick={() => setSignUpRole('patient')}
              >
                <UserRound size={20} strokeWidth={1.6} />
                <span>مريض</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={signUpRole === 'clinic_owner'}
                className={signUpRole === 'clinic_owner' ? 'selected' : ''}
                onClick={() => setSignUpRole('clinic_owner')}
              >
                <Building2 size={20} strokeWidth={1.6} />
                <span>عيادة أو مركز طبي</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={signUpRole === 'solo_doctor'}
                className={signUpRole === 'solo_doctor' ? 'selected' : ''}
                onClick={() => setSignUpRole('solo_doctor')}
              >
                <Stethoscope size={20} strokeWidth={1.6} />
                <span>طبيب بعيادة خاصة</span>
              </button>
            </div>
            {signUpRole === 'clinic_owner' && (
              <p className="muted auth-role-hint">
                بعد إنشاء الحساب: بيانات المركز والطبيب الأول والترخيص، في ثلاث خطوات قصيرة.
              </p>
            )}
            {signUpRole === 'solo_doctor' && (
              <p className="muted auth-role-hint">
                عيادتك الخاصة: نجهّز لك عيادة باسمك على الباقة الفردية، وتكون أنت طبيبها، فتستقبل
                الحجوزات وتكتب سجلاتك بنفسك. وإن كنت تعمل في عيادة قائمة، فالعيادة تنشئ حسابك وتدعوك
                إليه بالبريد.
              </p>
            )}
            {signupConfirmation ? (
              <div className="auth-confirmation" role="status">
                <Check size={20} />
                <div>
                  <p>{signupConfirmation}</p>
                  <button
                    type="button"
                    className="text-link auth-secondary-action"
                    onClick={() => switchMode('signin')}
                  >
                    العودة إلى تسجيل الدخول
                  </button>
                </div>
              </div>
            ) : (
              <>
                <Field label="الاسم الكامل">
                  <div className="input-icon">
                    <UserRound size={18} />
                    <input
                      id="signup-name"
                      type="text"
                      autoComplete="name"
                      required
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (signUpErrors.fullName)
                          setSignUpErrors((prev) => ({ ...prev, fullName: undefined }));
                      }}
                      placeholder="مثال: أحمد الحلبي"
                      aria-invalid={Boolean(signUpErrors.fullName)}
                      aria-describedby={signUpErrors.fullName ? 'signup-name-error' : undefined}
                    />
                  </div>
                  {signUpErrors.fullName && (
                    <small className="field-error" id="signup-name-error" role="alert">
                      {signUpErrors.fullName}
                    </small>
                  )}
                </Field>
                <Field label={signUpRole === 'patient' ? 'رقم الهاتف (اختياري)' : 'رقم الهاتف'}>
                  <div className="input-icon" dir="ltr">
                    <Phone size={18} />
                    <input
                      id="signup-phone"
                      type="tel"
                      autoComplete="tel"
                      required={signUpRole !== 'patient'}
                      value={signUpPhone}
                      onChange={(e) => {
                        setSignUpPhone(e.target.value);
                        if (signUpErrors.phone)
                          setSignUpErrors((prev) => ({ ...prev, phone: undefined }));
                      }}
                      placeholder="09xxxxxxxx"
                      dir="ltr"
                      aria-invalid={Boolean(signUpErrors.phone)}
                      aria-describedby={signUpErrors.phone ? 'signup-phone-error' : undefined}
                    />
                  </div>
                  {signUpErrors.phone && (
                    <small className="field-error" id="signup-phone-error" role="alert">
                      {signUpErrors.phone}
                    </small>
                  )}
                </Field>
                {signUpRole === 'clinic_owner' && (
                  <Field label="اسم المركز أو العيادة">
                    <div className="input-icon">
                      <Building2 size={18} />
                      <input
                        id="signup-clinic"
                        type="text"
                        autoComplete="organization"
                        required
                        value={signUpClinicName}
                        onChange={(e) => {
                          setSignUpClinicName(e.target.value);
                          if (signUpErrors.clinicName)
                            setSignUpErrors((prev) => ({ ...prev, clinicName: undefined }));
                        }}
                        placeholder="مثال: مركز الأمل الطبي"
                        aria-invalid={Boolean(signUpErrors.clinicName)}
                        aria-describedby={
                          signUpErrors.clinicName ? 'signup-clinic-error' : undefined
                        }
                      />
                    </div>
                    {signUpErrors.clinicName && (
                      <small className="field-error" id="signup-clinic-error" role="alert">
                        {signUpErrors.clinicName}
                      </small>
                    )}
                  </Field>
                )}
                {signUpRole === 'solo_doctor' && (
                  <Field label="التخصص">
                    <select
                      id="signup-specialty"
                      className="auth-select"
                      value={signUpSpecialty}
                      onChange={(e) => setSignUpSpecialty(e.target.value)}
                    >
                      {DEFAULT_SPECIALTIES.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field label="البريد الإلكتروني">
                  <div className="input-icon" dir="ltr">
                    <Mail size={18} />
                    <input
                      id="signup-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={signUpEmail}
                      onChange={(e) => {
                        setSignUpEmail(e.target.value);
                        if (signUpErrors.email)
                          setSignUpErrors((prev) => ({ ...prev, email: undefined }));
                      }}
                      placeholder="you@example.com"
                      dir="ltr"
                      aria-invalid={Boolean(signUpErrors.email)}
                      aria-describedby={signUpErrors.email ? 'signup-email-error' : undefined}
                    />
                  </div>
                  {signUpErrors.email && (
                    <small className="field-error" id="signup-email-error" role="alert">
                      {signUpErrors.email}
                    </small>
                  )}
                </Field>
                <Field label="كلمة المرور" hint="6 أحرف أو أرقام على الأقل">
                  <div className="input-icon" dir="ltr">
                    <LockKeyhole size={18} />
                    <input
                      id="signup-password"
                      type={showSignUpPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={signUpPassword}
                      onChange={(e) => {
                        setSignUpPassword(e.target.value);
                        if (signUpErrors.password)
                          setSignUpErrors((prev) => ({ ...prev, password: undefined }));
                      }}
                      placeholder="••••••••"
                      dir="ltr"
                      aria-invalid={Boolean(signUpErrors.password)}
                      aria-describedby={signUpErrors.password ? 'signup-password-error' : undefined}
                    />
                    <button
                      type="button"
                      className="input-end-action"
                      onClick={() => setShowSignUpPassword((v) => !v)}
                      aria-label={showSignUpPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    >
                      {showSignUpPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  {signUpErrors.password && (
                    <small className="field-error" id="signup-password-error" role="alert">
                      {signUpErrors.password}
                    </small>
                  )}
                </Field>
                <Field label="تأكيد كلمة المرور">
                  <div className="input-icon" dir="ltr">
                    <LockKeyhole size={18} />
                    <input
                      id="signup-confirm-password"
                      type={showSignUpConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={signUpConfirmPassword}
                      onChange={(e) => {
                        setSignUpConfirmPassword(e.target.value);
                        if (signUpErrors.confirmPassword)
                          setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                      }}
                      placeholder="••••••••"
                      dir="ltr"
                      aria-invalid={Boolean(signUpErrors.confirmPassword)}
                      aria-describedby={
                        signUpErrors.confirmPassword ? 'signup-confirm-error' : undefined
                      }
                    />
                    <button
                      type="button"
                      className="input-end-action"
                      onClick={() => setShowSignUpConfirmPassword((v) => !v)}
                      aria-label={
                        showSignUpConfirmPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'
                      }
                    >
                      {showSignUpConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  {signUpErrors.confirmPassword && (
                    <small className="field-error" id="signup-confirm-error" role="alert">
                      {signUpErrors.confirmPassword}
                    </small>
                  )}
                </Field>
                <Button className="full-width" variant="default" type="submit" disabled={busy}>
                  {busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}
                  {busy
                    ? 'جارٍ إنشاء الحساب...'
                    : signUpRole === 'clinic_owner'
                      ? 'إنشاء الحساب ومتابعة بيانات المركز'
                      : 'إنشاء حساب'}
                </Button>
                {signupError && (
                  <div className="auth-alert" role="alert" style={{ marginTop: 14 }}>
                    <p>{signupError.message}</p>
                    <button type="button" className="text-link" onClick={clearSignupError}>
                      إخفاء
                    </button>
                  </div>
                )}
              </>
            )}
          </form>
        </>
      )}

      {mode === 'signin' && demoMode && (
        <div className="demo-login-panel">
          <div className="demo-login-heading">
            <span className="live-dot" />
            <strong>تسجيل الدخول السريع للأدوار</strong>
            <span>الوصول المباشر للمنظومة</span>
          </div>
          <p>اختر حسابك المعتمد للانتقال المباشر إلى مساحة العمل الخاصة بك.</p>
          <div className="demo-role-grid">
            {[
              { role: 'clinic_owner', label: 'مدير المركز', icon: Building2 },
              { role: 'doctor', label: 'طبيب', icon: Stethoscope },
              { role: 'receptionist', label: 'الاستقبال', icon: UsersRound },
              { role: 'patient', label: 'مريض', icon: UserRound },
              { role: 'super_admin', label: 'مدير المنصة', icon: ShieldCheck },
            ].map((r) => (
              <button
                key={r.role}
                type="button"
                disabled={busy || !!demoBusy}
                onClick={() => {
                  setDemoBusy(r.role);
                  login(r.role, nextParam).finally(() => setDemoBusy(''));
                }}
              >
                {demoBusy === r.role ? (
                  <LoaderCircle className="spin" size={20} />
                ) : (
                  <r.icon size={20} strokeWidth={1.6} />
                )}
                <span>{r.label}</span>
                <ArrowUpLeft size={14} />
              </button>
            ))}
          </div>
        </div>
      )}

      {mode !== 'reset' && !(mode === 'signup' && signUpRole === 'clinic_owner') && (
        <p className="auth-bottom">
          هل تدير عيادة أو مركزًا طبيًا؟{' '}
          <Link
            href="/login?mode=signup&role=clinic_owner"
            onClick={(e) => {
              e.preventDefault();
              switchMode('signup');
              setSignUpRole('clinic_owner');
            }}
          >
            ابدأ رحلتك معنا
          </Link>
        </p>
      )}
    </AuthLayout>
  );
}
const DEFAULT_SPECIALTIES = [
  'الطب العام',
  'طب الأطفال',
  'طب الأسنان',
  'القلب والأوعية',
  'الأمراض الجلدية',
  'طب العيون',
];

export function Onboarding() {
  const { act, data } = useApp();
  const authUser = data?.user;
  // Prefer the specialties the database actually has; the constant is a fallback
  // for a first render or an unreachable directory.
  const fromDirectory = (data?.references ?? [])
    .filter((reference) => reference.type === 'specialty')
    .map((reference) => reference.name);
  const specialtyOptions = fromDirectory.length > 0 ? fromDirectory : DEFAULT_SPECIALTIES;
  const [step, setStep] = useState(1),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    city: 'دمشق',
    district: '',
    address: '',
    phone: '',
    specialty: 'الطب العام',
    doctorName: '',
    email: authUser?.email ?? '',
    license: '',
    tier: 'solo_starter',
  });
  // A patient who lands here is asking to become a clinic owner: say so plainly
  // instead of showing them another role's form as if it were their own page.
  const [patientConfirmed, setPatientConfirmed] = useState(false);
  const isPatient = authUser?.role === 'patient';

  useEffect(() => {
    if (authUser) {
      setForm((f) => ({
        ...f,
        email: f.email || authUser.email || '',
        doctorName: f.doctorName || authUser.name || '',
      }));
    }
  }, [authUser]);

  // The sign-up form already asked this role for these; do not ask twice.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const clinic = params.get('clinic');
    const specialty = params.get('specialty');
    const phone = params.get('phone');
    const solo = params.get('solo') === '1';
    setForm((f) => ({
      ...f,
      name: clinic ? clinic : f.name,
      specialty: specialty ?? f.specialty,
      phone: phone ? phone : f.phone,
      tier: solo ? 'solo_starter' : f.tier,
    }));
  }, []);
  const change = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (step < 3) {
      setStep(step + 1);
      return;
    }
    setBusy(true);
    const created = await act('onboard', form, 'تم إنشاء المركز وإرسال طلب الاعتماد', (result) => {
      const warning = (result as { inviteWarning?: { email?: string } } | null)?.inviteWarning;
      setInviteNotice(warning?.email ?? null);
    });
    if (created) setDone(true);
    setBusy(false);
  }
  // A patient who opens this page is not looking at their own account page: they
  // are asking to turn their account into a clinic. Say that in those words, and
  // let them decide, before any clinic form appears.
  if (isPatient && !patientConfirmed) {
    return (
      <div className="onboarding-page public-container">
        <div className="onboarding-form card onboarding-card">
          <span className="eyebrow">أنت مسجل الدخول كمريض</span>
          <h2>هل تريد تحويل حسابك إلى عيادة؟</h2>
          <p>
            هذا النموذج ليس صفحة حسابك، بل طلب إنشاء عيادة أو مركز طبي. إن أكملته يصبح حسابك حساب
            مالك عيادة، وتنتقل مواعيدك كمراجع إلى مساحة العمل، ويبقى بريدك وكلمة مرورك كما هما.
          </p>
          <Button className="full-width" type="button" onClick={() => setPatientConfirmed(true)}>
            <Building2 size={17} />
            أنشئ عيادتي بهذا الحساب
          </Button>
          <p className="muted" style={{ marginTop: 12 }}>
            إن كنت تريد البقاء مريضًا فقط،{' '}
            <Link href="/my-appointments" className="text-link">
              عُد إلى مواعيدي
            </Link>
            .
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="onboarding-page public-container">
      <div className="onboarding-intro">
        <span className="eyebrow">لرعاية تستحق التنظيم</span>
        <h1>
          مركزك الطبي،
          <br />
          <span>بداية جديدة.</span>
        </h1>
        <p>
          لنجهّز مساحة عمل تناسبك.
          <br />
          ثلاث خطوات بسيطة، وفترة تجريبية لمدة 14 يومًا.
        </p>
        <div className="onboarding-benefits">
          {[
            'كل المواعيد في تقويم واحد',
            'مساحة خاصة لكل عضو في الفريق',
            'ملفات طبية ووصفات أكثر تنظيمًا',
          ].map((s) => (
            <span key={s}>
              <Check size={17} />
              {s}
            </span>
          ))}
        </div>
        <div className="onboarding-note">
          <ShieldCheck size={24} />
          <p>
            تبدأ رحلة اعتماد المركز بمراجعة الترخيص.
            <br />
            لن يظهر الأطباء في البحث قبل الاعتماد.
          </p>
        </div>
      </div>
      <div className="onboarding-form card onboarding-card">
        {done ? (
          <div className="onboarding-success">
            <span className="success-illustration">
              <Check size={50} />
            </span>
            <h2>أهلاً بمركزك في كلينك بوك</h2>
            <p>
              تم حفظ بيانات مركزك بنجاح وأُرسلت للمراجعة والاعتماد. يمكنك الآن البدء في تهيئة مساحة
              عملك وإدارة العيادة.
            </p>
            {inviteNotice && (
              <p className="muted">
                مركزك جاهز، لكننا لم نتمكن من إرسال دعوة إلى {inviteNotice} الآن. أضفه إلى الفريق من
                مساحة العمل عندما يعود الإرسال.
              </p>
            )}
            <Link href="/workspace/dashboard" className="btn btn-primary full-width">
              انتقل لمساحة العمل <ArrowLeft size={18} />
            </Link>
            <small>نظام سحابي آمن ومحمي · متوافق مع معايير الرعاية الصحية</small>
          </div>
        ) : (
          <>
            <div className="onboarding-steps">
              {['المركز', 'الطبيب', 'الباقة'].map((s, i) => (
                <div className={step >= i + 1 ? 'active' : ''} key={s}>
                  <span>{step > i + 1 ? <Check size={16} /> : i + 1}</span>
                  {s}
                </div>
              ))}
            </div>
            <h2>
              {step === 1
                ? 'لنتعرف إلى مركزك'
                : step === 2
                  ? 'الرعاية تبدأ بفريقك'
                  : 'اختر مساحة تناسب طموحك'}
            </h2>
            <p className="muted">
              {step === 1
                ? 'أخبرنا عن المكان الذي تصنع فيه الفرق.'
                : step === 2
                  ? 'بيانات الطبيب الأول والترخيص الطبي.'
                  : 'تبدأ التجربة بباقة Starter. يمكنك طلب تفعيل Pro لاحقًا من صفحة الفوترة.'}
            </p>
            <form onSubmit={submit}>
              {step === 1 ? (
                <>
                  <Field label="اسم المركز أو العيادة">
                    <input
                      required
                      minLength={2}
                      value={form.name}
                      onChange={(e) => change('name', e.target.value)}
                      placeholder="مثل: مركز الحياة الطبي"
                    />
                  </Field>
                  <div className="form-grid">
                    <Field label="المدينة">
                      <select value={form.city} onChange={(e) => change('city', e.target.value)}>
                        <option>دمشق</option>
                        <option>حلب</option>
                        <option>حمص</option>
                        <option>اللاذقية</option>
                      </select>
                    </Field>
                    <Field label="الحي">
                      <input
                        required
                        minLength={2}
                        value={form.district}
                        onChange={(e) => change('district', e.target.value)}
                      />
                    </Field>
                  </div>
                  <Field label="هاتف المركز">
                    <input
                      dir="ltr"
                      required
                      minLength={7}
                      maxLength={25}
                      value={form.phone}
                      onChange={(e) => change('phone', e.target.value)}
                      placeholder="+963"
                    />
                  </Field>
                  <Field label="عنوان المركز (الشارع والبناء)">
                    <input
                      required
                      minLength={3}
                      value={form.address}
                      onChange={(e) => change('address', e.target.value)}
                      placeholder="مثل: شارع بغداد، بناء ١٢"
                    />
                  </Field>
                </>
              ) : step === 2 ? (
                <>
                  <Field label="اسم الطبيب الكامل">
                    <input
                      required
                      minLength={2}
                      value={form.doctorName}
                      onChange={(e) => change('doctorName', e.target.value)}
                    />
                  </Field>
                  <Field label="تخصص الطبيب الأول">
                    <select
                      required
                      value={form.specialty}
                      onChange={(e) => change('specialty', e.target.value)}
                    >
                      {specialtyOptions.map((specialty) => (
                        <option key={specialty}>{specialty}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="البريد الإلكتروني للطبيب الأول">
                    <input
                      required
                      type="email"
                      dir="ltr"
                      value={form.email}
                      onChange={(e) => change('email', e.target.value)}
                    />
                  </Field>
                  <Field label="رقم الترخيص الطبي">
                    <input
                      required
                      minLength={2}
                      value={form.license}
                      onChange={(e) => change('license', e.target.value)}
                      placeholder="رقم الترخيص النقابي أو الوزاري"
                    />
                  </Field>
                  <div className="info-note">
                    استخدم بريدًا مختلفًا عن المدير لتسجيل الدخول بحساب طبيب معالج مستقل. تتطلب
                    بيانات الطبيب الاعتماد قبل إتاحة الحجز.
                  </div>
                </>
              ) : (
                <>
                  <div className="onboarding-plans">
                    {[
                      {
                        key: 'solo_starter',
                        name: 'Solo Starter',
                        subtitle: 'لعيادتك الفردية',
                        fee: 19,
                        text: 'طبيب واحد · فرع واحد · حجز إلكتروني',
                      },
                      {
                        key: 'clinic_pro',
                        name: 'Clinic Pro',
                        subtitle: 'لمركزك المتكامل',
                        fee: 59,
                        text: '10 أطباء · 3 فروع · فريق استقبال · ملفات طبية',
                      },
                    ].map((p) => (
                      <label key={p.key} className={form.tier === p.key ? 'selected' : ''}>
                        <input
                          type="radio"
                          name="onboarding-tier"
                          checked={form.tier === p.key}
                          disabled={p.key !== 'solo_starter'}
                          onChange={() => change('tier', p.key)}
                        />
                        <div>
                          <span>
                            {p.key === 'clinic_pro' ? 'بطلب تفعيل بعد التسجيل' : p.subtitle}
                          </span>
                          <h3 dir="ltr">{p.name}</h3>
                          <p>{p.text}</p>
                        </div>
                        <strong>
                          ${p.fee}
                          <small>/شهر*</small>
                        </strong>
                      </label>
                    ))}
                  </div>
                  <div className="info-note">
                    تجربة Starter لمدة 14 يومًا: طبيب واحد وفرع واحد. Pro لا يتفعّل باختيار الباقة
                    هنا؛ يُطلب لاحقًا من صفحة الفوترة ويحتاج موافقة الإدارة.
                  </div>
                </>
              )}
              <div className="form-footer">
                {step > 1 && (
                  <Button type="button" variant="outline" onClick={() => setStep(step - 1)}>
                    <ArrowRight size={17} />
                    السابق
                  </Button>
                )}
                <Button type="submit" disabled={busy}>
                  {busy ? (
                    <LoaderCircle size={18} className="spin" />
                  ) : step === 3 ? (
                    <Check size={18} />
                  ) : null}
                  {step === 3 ? 'إنشاء المركز وإرسال الاعتماد' : 'الخطوة التالية'}
                  {step < 3 && <ArrowLeft size={18} />}
                </Button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Landing page for the recovery link Supabase emails out. The link comes back
 * through /auth/callback, which exchanges the code for a session and lands here;
 * this form then sets the new password with that session and sends the person to
 * wherever their role belongs.
 */
export function ResetPassword() {
  const { setNewPassword } = useApp();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A recovery link arrives with its tokens in the URL fragment, which the server
  // never sees. Until they are exchanged for a session, saving a password would
  // fail with "expired link" no matter what the person typed.
  const [linkState, setLinkState] = useState<'idle' | 'opening' | 'ready' | 'invalid'>('idle');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const accessToken = hash.get('access_token');
    const refreshToken = hash.get('refresh_token');
    if (!accessToken || !refreshToken) {
      setLinkState('ready');
      return;
    }
    setLinkState('opening');
    void (async () => {
      try {
        const r = await fetch('/api/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'recover', accessToken, refreshToken }),
        });
        const j = await r.json();
        if (!r.ok || !j.success) {
          setLinkState('invalid');
          setError(j.error ?? 'انتهت صلاحية الرابط. اطلب رابط استعادة جديداً.');
          return;
        }
        // The tokens have served their purpose; keep them out of the address bar.
        window.history.replaceState(null, '', window.location.pathname);
        setLinkState('ready');
      } catch {
        setLinkState('invalid');
        setError('تعذر فتح رابط الاستعادة الآن. حاول بعد قليل.');
      }
    })();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (linkState === 'opening') return;
    if (linkState === 'invalid') {
      setError('انتهت صلاحية الرابط. اطلب رابط استعادة جديداً من صفحة الدخول.');
      return;
    }
    if (password.length < 6) {
      setError('كلمة المرور يجب أن تكون 6 خانات على الأقل.');
      return;
    }
    if (password !== confirm) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await setNewPassword(password);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout backHref="/login" backLabel="العودة لتسجيل الدخول">
      <span className="eyebrow">كلمة مرور جديدة</span>
      <h1>
        اختر كلمة مرور
        <br />
        تعرفها وحدك.
      </h1>
      <p>بعد الحفظ تدخل مباشرة إلى حسابك.</p>
      {linkState === 'opening' && (
        <div className="auth-notice" role="status">
          <p>جارٍ التحقق من الرابط…</p>
        </div>
      )}
      {linkState === 'invalid' && (
        <div className="auth-alert" role="alert">
          <p>
            هذا الرابط لم يعد صالحاً.{' '}
            <Link href="/login" className="text-link">
              اطلب رابطاً جديداً
            </Link>
            .
          </p>
        </div>
      )}
      <form onSubmit={submit} noValidate>
        <Field label="كلمة المرور الجديدة">
          <div className="input-icon" dir="ltr">
            <LockKeyhole size={18} />
            <input
              id="new-password"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error && linkState === 'ready') setError('');
              }}
              placeholder="••••••••"
              dir="ltr"
              aria-invalid={Boolean(error) && linkState === 'ready'}
            />
            <button
              type="button"
              className="input-end-action"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
            >
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </Field>
        <Field label="تأكيد كلمة المرور">
          <div className="input-icon" dir="ltr">
            <LockKeyhole size={18} />
            <input
              id="confirm-password"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
                if (error && linkState === 'ready') setError('');
              }}
              placeholder="••••••••"
              dir="ltr"
              aria-invalid={Boolean(error) && linkState === 'ready'}
              aria-describedby={error ? 'reset-error' : undefined}
            />
            <button
              type="button"
              className="input-end-action"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
            >
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </Field>
        {error && linkState !== 'invalid' && (
          <small className="field-error" id="reset-error" role="alert">
            {error}
          </small>
        )}
        <Button
          className="full-width"
          variant="default"
          type="submit"
          disabled={busy || linkState === 'opening' || linkState === 'invalid'}
        >
          {busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}
          {busy ? 'جارٍ الحفظ...' : 'حفظ كلمة المرور'}
        </Button>
      </form>
    </AuthLayout>
  );
}
