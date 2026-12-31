import { test, expect, type Page } from '@playwright/test';

async function loaded(page: Page) {
  await expect(page.locator('[data-app-ready="true"]')).toBeAttached({ timeout: 15000 });
  await expect(page.locator('.loading-screen')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('Auth Flow, Role Grid, Password Toggles & Navigation Redirection', () => {
  test.beforeEach(async ({ page }) => {
    // Clear cookies to start unauthenticated
    await page.context().clearCookies();
  });

  test('1. Symmetrical role grid, password visibility toggles and mismatch validation', async ({
    page,
  }) => {
    await page.goto('/login');
    await loaded(page);

    // Verify Sign In view elements
    await expect(page.getByRole('tab', { name: 'تسجيل الدخول' })).toHaveClass(/active/);
    await expect(page.getByLabel('البريد الإلكتروني')).toBeVisible();

    // Verify password visibility toggle on Sign In
    const signInPasswordInput = page.locator('input[type="password"]').first();
    await signInPasswordInput.fill('secret123');
    await expect(signInPasswordInput).toHaveAttribute('type', 'password');

    const toggleBtn = page.getByRole('button', { name: 'إظهار كلمة المرور' }).first();
    await toggleBtn.click();
    await expect(page.locator('input[placeholder="••••••••"]').first()).toHaveAttribute(
      'type',
      'text',
    );
    await page.getByRole('button', { name: 'إخفاء كلمة المرور' }).first().click();
    await expect(page.locator('input[placeholder="••••••••"]').first()).toHaveAttribute(
      'type',
      'password',
    );

    // Switch to Sign Up tab
    await page.getByRole('tab', { name: 'حساب جديد' }).click();
    await expect(page.getByRole('tab', { name: 'حساب جديد' })).toHaveClass(/active/);

    // Verify direct patient signup form without role selector
    await expect(page.getByLabel('الاسم الكامل')).toBeVisible();
    await expect(page.getByLabel('البريد الإلكتروني')).toBeVisible();

    // Fill signup form with mismatching passwords
    await page.getByLabel('الاسم الكامل').fill('مريض اختبار جديد');
    await page.getByLabel('البريد الإلكتروني').fill('test-mismatch@clinicbook.demo');
    const passwordInputs = page.locator('form input[placeholder="••••••••"]');
    await passwordInputs.nth(0).fill('password123');
    await passwordInputs.nth(1).fill('differentPassword123');
    await page.getByRole('button', { name: 'إنشاء حساب' }).click();

    // Verify error toast
    await expect(page.getByText('كلمتا المرور غير متطابقتين')).toBeVisible();
  });

  test('3. Clinic owner signup creates account and redirects directly to onboarding with prefilled email', async ({
    page,
  }) => {
    await page.goto('/login');
    await loaded(page);

    // Switch to Sign Up tab
    await page.getByRole('tab', { name: 'حساب جديد' }).click();

    // Select clinic owner role
    const clinicBtn = page.getByRole('radio', { name: 'عيادة أو مركز طبي' });
    await clinicBtn.click();
    await expect(clinicBtn).toHaveAttribute('aria-checked', 'true');
    await expect(clinicBtn).toHaveClass(/selected/);

    // Fill form with valid credentials. A clinic account asks for its phone and
    // its clinic name here, because onboarding carries both forward.
    const ownerEmail = `owner-${Date.now()}@clinicbook.demo`;
    await page.getByLabel('الاسم الكامل').fill('د. غياث البكري');
    await page.getByLabel('رقم الهاتف', { exact: true }).fill('0933112233');
    await page.getByLabel('اسم المركز أو العيادة').fill('مركز الأمل الطبي');
    await page.getByLabel('البريد الإلكتروني').fill(ownerEmail);

    const passwordInputs = page.locator('form input[placeholder="••••••••"]');
    await passwordInputs.nth(0).fill('ownerSecret123');
    await passwordInputs.nth(1).fill('ownerSecret123');

    // Submit. A clinic owner gets the role-specific label, so the button they press
    // says what happens next.
    await page.getByRole('button', { name: 'إنشاء الحساب ومتابعة بيانات المركز' }).click();

    // Wait for redirect to /register-clinic?onboarding=1
    await page.waitForURL(
      (url) => url.pathname === '/register-clinic' && url.searchParams.get('onboarding') === '1',
    );
    await expect(page).toHaveURL(/\/register-clinic\?onboarding=1/);

    // Verify onboarding form loaded and prefilled email. The form is a controlled
    // component, so wait for the hydrated app before typing: filling the
    // server-rendered markup loses the values when hydration replaces it.
    await loaded(page);
    await expect(page.locator('.onboarding-intro')).toBeVisible();
    // The clinic name typed at sign-up is carried in, not asked a second time.
    await expect(page.getByLabel('اسم المركز أو العيادة')).toHaveValue('مركز الأمل الطبي');

    // Fill Step 1
    await page.getByLabel('الحي').fill('القصاع');
    await page.getByLabel('هاتف المركز').fill('+963 11 223 3445');
    await page.getByLabel('عنوان المركز (الشارع والبناء)').fill('شارع بغداد، بناء ١٢');
    await page.getByRole('button', { name: 'الخطوة التالية' }).click();

    // The first doctor email defaults to the owner email, but supports a separate invitation.
    const adminEmailField = page.getByLabel('البريد الإلكتروني للطبيب الأول');
    await expect(adminEmailField).toBeVisible();
    await expect(adminEmailField).toHaveValue(ownerEmail);
    await expect(adminEmailField).toBeEditable();
  });

  test('2. Rejects invalid credentials and succeeds with valid credentials using next return parameter', async ({
    page,
  }) => {
    // Navigate to login with ?next=/search
    await page.goto('/login?next=/search');
    await loaded(page);

    // Attempt sign in with wrong password for seed user
    await page.getByLabel('البريد الإلكتروني').fill('patient@clinicbook.demo');
    await page.locator('input[type="password"]').first().fill('completelyWrongPassword!');
    const rejected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/session' &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    expect((await rejected).status()).toBe(401);

    // Verify rejection toast
    await expect(page.getByText('البريد الإلكتروني أو كلمة المرور غير صحيحة')).toBeVisible();

    // Enter correct demo password
    await page.locator('input[type="password"]').first().fill('demo1234');
    const accepted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/session' &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    expect((await accepted).status()).toBe(200);

    // Should redirect to ?next destination (/search)
    await page.waitForURL(/\/search/);
    await expect(page).toHaveURL(/\/search/);
    await loaded(page);

    // The header carries the patient's appointments link and the one sign-out control.
    const header = page.locator('.public-header');
    await expect(header.getByRole('link', { name: 'مواعيدي' })).toBeVisible();
    await expect(header.getByText('تسجيل الخروج')).toHaveCount(1);
    const logoutBtn = header.getByRole('button', { name: 'تسجيل الخروج' });
    await expect(logoutBtn).toBeVisible();

    // Click logout
    const loggedOut = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/session' &&
        response.request().method() === 'DELETE',
    );
    await logoutBtn.click();
    expect((await loggedOut).ok()).toBeTruthy();
    await page.waitForURL('http://localhost:3000/');
    await expect(page.locator('.public-nav-actions').getByText('تسجيل الدخول')).toBeVisible();
  });
});
