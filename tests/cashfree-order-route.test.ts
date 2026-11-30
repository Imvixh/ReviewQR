import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getAuthenticatedClient: vi.fn(),
  createAdminClient: vi.fn(),
  getCashfreeConfig: vi.fn(),
  getCashfreeMode: vi.fn(),
  cashfreeRequest: vi.fn(),
  rpc: vi.fn(),
  saveSession: vi.fn(),
  getSuperAdminAuthContext: vi.fn(),
}));

vi.mock('../src/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('../src/lib/supabase/authenticated-client', () => ({ getAuthenticatedClient: mocks.getAuthenticatedClient }));
vi.mock('../src/lib/supabase/admin', () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock('../src/lib/supabase/env', () => ({ isSupabaseConfigured: true }));
vi.mock('../src/lib/payments/cashfree', () => ({
  getCashfreeConfig: mocks.getCashfreeConfig,
  getCashfreeConfigMissing: () => [],
  getCashfreeMode: mocks.getCashfreeMode,
  cashfreeRequest: mocks.cashfreeRequest,
}));
vi.mock('../src/lib/auth/super-admin', () => ({ getSuperAdminAuthContext: mocks.getSuperAdminAuthContext }));
vi.mock('server-only', () => ({}));

import { POST } from '../src/app/api/subscription/orders/route';

const user = { id: '6b7757a1-75f7-44c0-bbb9-6c9d0be24b25', email: 'owner@example.test' };
const idempotencyKey = '32c90f1a-181c-4cbd-8d17-8793e9e13d10';
const providerOrderId = 'rev_0123456789abcdef0123456789abcdef';

function request(body: unknown) {
  return new Request('https://reviewqr.example/api/subscription/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(body),
  });
}

describe('Cashfree order creation route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedClient.mockResolvedValue({ ok: true, user, supabase: {} });
    mocks.getSuperAdminAuthContext.mockResolvedValue({ ok: false, reason: 'FORBIDDEN', user });
    mocks.createClient.mockResolvedValue({ auth: { getUser: async () => ({ data: { user }, error: null }) } });
    mocks.getCashfreeConfig.mockReturnValue({ mode: 'sandbox', apiBaseUrl: 'https://sandbox.cashfree.com', clientId: 'sandbox-id', clientSecret: 'sandbox-secret', appOrigin: 'https://reviewqr.example' });
    mocks.getCashfreeMode.mockReturnValue('sandbox');
    mocks.rpc.mockResolvedValue({
      data: [{
        id: 'order-row-1',
        user_id: user.id,
        plan_key: 'monthly',
        amount_paise: 9900,
        currency: 'INR',
        provider_order_id: providerOrderId,
        status: 'pending',
        payment_session_id: null,
        idempotency_key: idempotencyKey,
      }],
      error: null,
    });
    mocks.cashfreeRequest.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        order_id: providerOrderId,
        order_amount: 99,
        order_currency: 'INR',
        payment_session_id: 'sandbox_session_123456789',
        order_expiry_time: '2026-11-28T12:30:00.000Z',
      },
    });
    const builder = {
      update: () => { (builder as { isUpdate?: boolean }).isUpdate = true; return builder; },
      eq: () => builder,
      is: () => builder,
      select: () => builder,
      maybeSingle: async () => ({ data: (builder as { isUpdate?: boolean }).isUpdate ? { id: 'order-row-1', amount_paise: 100, coupon_code_hash: createHash('sha256').update('REVVLY_ADMIN_TEST').digest('hex'), discount_paise: 9800 } : null, error: null }),
    };
    mocks.saveSession.mockReturnValue(builder);
    mocks.createAdminClient.mockReturnValue({
      rpc: mocks.rpc,
      from: mocks.saveSession,
    });
  });

  it('uses the server plan price and returns only a sandbox payment session', async () => {
    const response = await POST(request({ planKey: 'monthly', phone: '+91 98765 43210', amount: 1 }));
    const payload = await response.json();
    const providerPayload = JSON.parse(String(mocks.cashfreeRequest.mock.calls[0][2].body));

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ ok: true, amountPaise: 9900, planKey: 'monthly', mode: 'sandbox' });
    expect(providerPayload.order_amount).toBe(99);
    expect(providerPayload.order_currency).toBe('INR');
    expect(providerPayload.customer_details.customer_phone).toBe('9876543210');
    expect(providerPayload.order_meta.notify_url).toBe('https://reviewqr.example/api/payments/cashfree/webhook');
    expect(mocks.cashfreeRequest.mock.calls[0][1]).toBe('/orders');
  });

  it('rejects invalid plans before reserving a payment order', async () => {
    const response = await POST(request({ planKey: 'custom', phone: '9876543210', amount: 1 }));
    const payload = await response.json();
    expect(response.status).toBe(400);
    expect(payload.code).toBe('VALIDATION_ERROR');
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.cashfreeRequest).not.toHaveBeenCalled();
  });

  it('blocks starting another plan when a subscription is already active', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'ACTIVE_SUBSCRIPTION_EXISTS', code: 'P0001' } });
    const response = await POST(request({ planKey: 'monthly', phone: '9876543210' }));
    const payload = await response.json();
    expect(response.status).toBe(409);
    expect(payload.code).toBe('ACTIVE_SUBSCRIPTION_EXISTS');
    expect(mocks.cashfreeRequest).not.toHaveBeenCalled();
  });

  it('rejects the test coupon for a non-Super Admin before reserving an order', async () => {
    vi.stubEnv('CASHFREE_ADMIN_TEST_COUPON_CODE', 'REVVLY_ADMIN_TEST');
    const response = await POST(request({ planKey: 'monthly', phone: '9876543210', couponCode: 'REVVLY_ADMIN_TEST' }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'ADMIN_TEST_COUPON_UNAVAILABLE' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('rejects the test coupon in production mode even for a Super Admin', async () => {
    vi.stubEnv('CASHFREE_ADMIN_TEST_COUPON_CODE', 'REVVLY_ADMIN_TEST');
    mocks.getCashfreeMode.mockReturnValue('production');
    mocks.getSuperAdminAuthContext.mockResolvedValue({ ok: true, user, factorId: 'totp-1', aal: 'aal2' });
    const response = await POST(request({ planKey: 'monthly', phone: '9876543210', couponCode: 'REVVLY_ADMIN_TEST' }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'ADMIN_TEST_COUPON_UNAVAILABLE' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.cashfreeRequest).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('reserves the ₹1 amount only for an MFA-verified Super Admin and the configured code', async () => {
    vi.stubEnv('CASHFREE_ADMIN_TEST_COUPON_CODE', 'REVVLY_ADMIN_TEST');
    mocks.getSuperAdminAuthContext.mockResolvedValue({ ok: true, user, factorId: 'totp-1', aal: 'aal2' });
    mocks.rpc.mockResolvedValue({
      data: [{
        id: 'order-row-1', user_id: user.id, plan_key: 'monthly', amount_paise: 100,
        currency: 'INR', provider_order_id: providerOrderId, status: 'pending',
        payment_session_id: null,
        coupon_code_hash: createHash('sha256').update('REVVLY_ADMIN_TEST').digest('hex'),
        discount_paise: 9800, idempotency_key: idempotencyKey,
      }],
      error: null,
    });
    mocks.cashfreeRequest.mockResolvedValue({
      ok: true, status: 200,
      data: { order_id: providerOrderId, order_amount: 1, order_currency: 'INR', payment_session_id: 'sandbox_session_123456789' },
    });

    const response = await POST(request({ planKey: 'monthly', phone: '9876543210', couponCode: 'REVVLY_ADMIN_TEST', amountPaise: 1 }));
    const payload = await response.json();
    const providerPayload = JSON.parse(String(mocks.cashfreeRequest.mock.calls[0][2].body));

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ amountPaise: 100, discountPaise: 9800, couponApplied: true, mode: 'sandbox' });
    expect(providerPayload.order_amount).toBe(1);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_amount_paise: 100, p_coupon_code_hash: createHash('sha256').update('REVVLY_ADMIN_TEST').digest('hex') });
    expect(mocks.saveSession.mock.calls.length).toBeGreaterThanOrEqual(1);
    vi.unstubAllEnvs();
  });
});
