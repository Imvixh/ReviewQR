import { expect, test } from '@playwright/test';

test('account form normalizes email, exposes password, resends verification, and signs in', async ({ page }) => {
  let signupPayload: Record<string, unknown> | undefined;
  let resendCount = 0;
  let loginAttempts = 0;
  const accessBearerHeaders: string[] = [];

  await page.route(/auth\/v1\/signup(?:\?.*)?$/, async (route) => {
    signupPayload = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user: {
          id: 'local-signup-user',
          email: 'new.user@example.test',
          app_metadata: { provider: 'email', providers: ['email'] },
          user_metadata: {},
          aud: 'authenticated',
          created_at: '2026-11-29T00:00:00.000Z',
          identities: [{ id: 'local-signup-user', user_id: 'local-signup-user', identity_data: { email: 'new.user@example.test' }, provider: 'email' }],
        },
        session: null,
      }),
    });
  });
  await page.route(/auth\/v1\/resend(?:\?.*)?$/, async (route) => {
    resendCount += 1;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/subscription/access', async (route) => {
    const signedIn = loginAttempts >= 2;
    const authorization = route.request().headers()['x-supabase-authorization'];
    if (authorization) accessBearerHeaders.push(authorization);
    await route.fulfill({
      status: signedIn ? 403 : 401,
      contentType: 'application/json',
      body: JSON.stringify({ code: signedIn ? 'SUBSCRIPTION_REQUIRED' : 'UNAUTHENTICATED' }),
    });
  });
  await page.route(/auth\/v1\/token\?grant_type=password/, async (route) => {
    loginAttempts += 1;
    if (loginAttempts === 1) {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'invalid_credentials', msg: 'Invalid login credentials' }),
      });
      return;
    }
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'local-signup-user', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: `${header}.${payload}.local-signature`,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: 'local-refresh-token',
        user: { id: 'local-signup-user', email: 'new.user@example.test', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, aud: 'authenticated', created_at: '2026-11-29T00:00:00.000Z' },
      }),
    });
  });

  await page.goto('/qr-studio');
  await page.getByLabel('Business name').fill('Local Test Cafe');
  await page.getByLabel('City or location').fill('Bengaluru');
  await page.getByLabel('Business Category').fill('Cafe');
  await page.getByRole('button', { name: 'Direct Google Review' }).click();
  await page.getByRole('tab', { name: 'Paste Review Link' }).click();
  await page.getByRole('textbox', { name: 'Review link' }).fill('https://www.google.com/maps?cid=123456789');
  await page.getByLabel('I checked this link and confirm it opens the correct business review destination.').check();
  await page.getByRole('button', { name: 'Continue to QR Code Styling' }).click();
  await page.getByRole('button', { name: 'Continue to Poster Templates' }).click();
  await page.getByRole('button', { name: 'Continue to Preview / Download' }).click();
  await page.getByRole('button', { name: 'Download PNG' }).last().click();

  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Email', { exact: true }).fill('  NEW.USER@EXAMPLE.TEST  ');
  const signupPassword = page.locator('input[autocomplete="new-password"]');
  await signupPassword.fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(signupPassword).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(signupPassword).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Create account', exact: true }).last().click();

  await expect(page.getByText(/Check your inbox and spam folder/i)).toBeVisible();
  expect(signupPayload?.email).toBe('new.user@example.test');
  expect(signupPayload?.password).toBe('correct-horse-battery');
  await page.getByRole('button', { name: 'Resend verification email' }).click();
  await expect(page.getByRole('status').filter({ hasText: /verification link was sent/i })).toBeVisible();
  expect(resendCount).toBe(1);

  await page.getByRole('button', { name: 'Return to sign in' }).click();
  await page.getByLabel('Email', { exact: true }).fill('new.user@example.test');
  await page.locator('input[autocomplete="current-password"]').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();
  await expect(page.getByText('Invalid login credentials', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Subscription required' })).toBeVisible();
  await expect(page.getByRole('button', { name: /₹99 \/ month/ })).toBeVisible();
  expect(accessBearerHeaders.some((header) => header.startsWith('Bearer '))).toBe(true);
});

test('restoring the design after email verification returns an unpaid account to checkout', async ({ page }) => {
  await page.route('**/api/subscription/access', async (route) => {
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'SUBSCRIPTION_REQUIRED' }),
    });
  });
  await page.addInitScript(() => {
    sessionStorage.setItem('reviewqr.pending-download-design', JSON.stringify({
      businessName: 'Restored Cafe',
      location: 'Bengaluru',
      category: 'Cafe',
      googleReviewUrl: 'https://www.google.com/maps?cid=123456789',
      savedDestinationUrl: 'https://www.google.com/maps?cid=123456789',
      hasConfirmedDestination: true,
      activeTab: 'copy',
    }));
  });

  await page.goto('/qr-studio?resumeDownload=1');
  await expect(page.getByRole('heading', { name: 'Subscription required' })).toBeVisible();
  await expect(page.getByText('Your QR design is restored. Choose a plan to continue to secure QR download.')).toBeVisible();
  await expect(page.getByRole('button', { name: /₹99 \/ month/ })).toBeVisible();
});

test('a temporary entitlement lookup failure can be retried without signing in again', async ({ page }) => {
  let signedIn = false;
  let failedEntitlementLookup = false;
  await page.route(/auth\/v1\/token\?grant_type=password/, async (route) => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'local-retry-user', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    signedIn = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: `${header}.${payload}.local-signature`,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: 'local-refresh-token',
        user: { id: 'local-retry-user', email: 'retry@example.test', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, aud: 'authenticated', created_at: '2026-11-29T00:00:00.000Z' },
      }),
    });
  });
  await page.route('**/api/subscription/access', async (route) => {
    if (!signedIn) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"code":"UNAUTHENTICATED"}' });
    } else if (!failedEntitlementLookup) {
      failedEntitlementLookup = true;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"code":"ENTITLEMENT_UNAVAILABLE"}' });
    } else {
      await route.fulfill({ status: 403, contentType: 'application/json', body: '{"code":"SUBSCRIPTION_REQUIRED"}' });
    }
  });

  await page.goto('/qr-studio');
  await page.getByLabel('Business name').fill('Local Test Cafe');
  await page.getByLabel('City or location').fill('Bengaluru');
  await page.getByLabel('Business Category').fill('Cafe');
  await page.getByRole('button', { name: 'Direct Google Review' }).click();
  await page.getByRole('tab', { name: 'Paste Review Link' }).click();
  await page.getByRole('textbox', { name: 'Review link' }).fill('https://www.google.com/maps?cid=123456789');
  await page.getByLabel('I checked this link and confirm it opens the correct business review destination.').check();
  await page.getByRole('button', { name: 'Continue to QR Code Styling' }).click();
  await page.getByRole('button', { name: 'Continue to Poster Templates' }).click();
  await page.getByRole('button', { name: 'Continue to Preview / Download' }).click();
  await page.getByRole('button', { name: 'Download PNG' }).last().click();
  await page.getByLabel('Email', { exact: true }).fill('retry@example.test');
  await page.locator('input[autocomplete="current-password"]').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();

  await expect(page.getByText(/subscription status could not be loaded/i)).toBeVisible();
  await page.getByRole('button', { name: 'Retry account check' }).click();
  await expect(page.getByRole('heading', { name: 'Subscription required' })).toBeVisible();
});
