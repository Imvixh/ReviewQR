import { expect, test } from '@playwright/test';

const orderId = 'rev_0123456789abcdef0123456789abcdef';

test.describe('Cashfree subscription flow on localhost', () => {
  test('keeps QR Studio reachable on localhost', async ({ page }) => {
    await page.goto('/qr-studio');
    await expect(page.getByText('QR Design Studio', { exact: true })).toBeVisible();
    await expect(page.getByRole('group', { name: 'QR design steps' })).toBeVisible();

  });

  test('creates a direct QR preview locally and gates the actual guest download', async ({ page }) => {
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
    await expect(page.getByRole('heading', { name: 'Preview & Download' })).toBeVisible();

    await expect(page.getByTestId('qr-preview-locked')).toBeVisible();
    await expect(page.locator('img[alt="Scannable QR Code"]')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/phase5-locked-qr-preview.png', fullPage: true });

    const accessRequest = page.waitForRequest((request) =>
      request.url().endsWith('/api/subscription/access') && request.method() === 'GET'
    );
    await page.getByRole('button', { name: 'Download PNG' }).last().click();
    await accessRequest;
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sign in to download' })).toBeVisible();
    await expect(page.getByText('Sign in or create an account to download this QR poster. Your design will stay here.')).toBeVisible();
    await expect(page.getByTestId('qr-preview-locked')).toBeVisible();
  });

  test('does not grant access from a return URL and rejects unauthenticated checkout', async ({ page }) => {
    await page.goto(`/subscription/return?order_id=${orderId}`);
    await expect(page.getByRole('heading', { name: 'Check payment status' })).toBeVisible();
    await expect(page.getByText(/We will verify the payment directly with Cashfree/)).toBeVisible();
    await expect(page.getByText('Sign in to verify this payment. Your QR design is saved in this browser session.')).toBeVisible();

    const response = await page.request.post('/api/subscription/orders', {
      headers: { 'Idempotency-Key': '32c90f1a-181c-4cbd-8d17-8793e9e13d10' },
      data: { planKey: 'monthly', phone: '9876543210' },
    });
    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  test('keeps account billing and Super Admin billing private', async ({ page, request }) => {
    await page.goto('/subscription');
    await expect(page).toHaveURL(/\/qr-studio$/);

    const userBilling = await request.get('/api/subscription/billing');
    expect(userBilling.status()).toBe(401);
    expect(await userBilling.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

    const adminBilling = await request.get('/api/super-admin/billing?email=admin');
    expect(adminBilling.status()).toBe(401);
    expect(await adminBilling.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  test('rejects an unsigned or unconfigured Cashfree callback without creating a payment', async ({ request }) => {
    const response = await request.post('/api/payments/cashfree/webhook', {
      data: { type: 'PAYMENT_SUCCESS_WEBHOOK' },
    });
    expect([401, 503]).toContain(response.status());
    const payload = await response.json();
    expect(['INVALID_WEBHOOK_SIGNATURE', 'WEBHOOK_UNAVAILABLE']).toContain(payload.code);
  });
});
