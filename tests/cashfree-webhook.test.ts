import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  getCashfreeConfig: vi.fn(),
  verifyCashfreeWebhookSignature: vi.fn(),
  rupeesToPaise: vi.fn(),
  persistCashfreePaymentEvent: vi.fn(),
  verifyCashfreePaymentAndPersist: vi.fn(),
}));

vi.mock('../src/lib/supabase/admin', () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock('../src/lib/supabase/env', () => ({ isSupabaseConfigured: true }));
vi.mock('../src/lib/payments/cashfree', () => ({
  getCashfreeConfig: mocks.getCashfreeConfig,
  verifyCashfreeWebhookSignature: mocks.verifyCashfreeWebhookSignature,
  rupeesToPaise: mocks.rupeesToPaise,
}));
vi.mock('../src/lib/payments/process-cashfree', () => ({
  persistCashfreePaymentEvent: mocks.persistCashfreePaymentEvent,
  verifyCashfreePaymentAndPersist: mocks.verifyCashfreePaymentAndPersist,
}));

import { POST } from '../src/app/api/payments/cashfree/webhook/route';

const admin = { rpc: vi.fn() };
const providerOrderId = 'rev_0123456789abcdef0123456789abcdef';
const successBody = JSON.stringify({
  type: 'PAYMENT_SUCCESS_WEBHOOK',
  event_time: '2026-11-28T10:00:00Z',
  data: {
    order: { order_id: providerOrderId, order_currency: 'INR' },
    payment: { cf_payment_id: 'payment-456', payment_status: 'SUCCESS', payment_amount: 99, payment_currency: 'INR' },
  },
});

function request(body = successBody) {
  return new Request('https://reviewqr.example/api/payments/cashfree/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-signature': 'valid-signature',
      'x-webhook-timestamp': '1785401067911',
      'x-idempotency-key': 'cashfree-event-1',
    },
    body,
  });
}

describe('Cashfree webhook route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAdminClient.mockReturnValue(admin);
    mocks.getCashfreeConfig.mockReturnValue({ clientId: 'sandbox-id', clientSecret: 'sandbox-secret', appOrigin: 'https://reviewqr.example' });
    mocks.verifyCashfreeWebhookSignature.mockReturnValue(true);
    mocks.rupeesToPaise.mockReturnValue(9900);
    mocks.verifyCashfreePaymentAndPersist.mockResolvedValue({ ok: true, status: 'verified' });
    mocks.persistCashfreePaymentEvent.mockResolvedValue({ ok: true, status: 'processed' });
  });

  it('rejects an invalid signature before accessing privileged database operations', async () => {
    mocks.verifyCashfreeWebhookSignature.mockReturnValue(false);
    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.verifyCashfreePaymentAndPersist).not.toHaveBeenCalled();
  });

  it('requires the Cashfree API payment check to confirm success', async () => {
    mocks.verifyCashfreePaymentAndPersist.mockResolvedValue({ ok: true, status: 'pending' });
    const response = await POST(request());

    expect(response.status).toBe(503);
    expect(mocks.verifyCashfreePaymentAndPersist).toHaveBeenCalledWith(admin, expect.objectContaining({
      providerOrderId,
      providerPaymentId: 'payment-456',
      expectedWebhookAmountPaise: 9900,
      expectedWebhookCurrency: 'INR',
      source: 'webhook',
    }));
  });

  it('acknowledges a successful payment only after server-side verification', async () => {
    const response = await POST(request());
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({ ok: true, status: 'verified' });
  });

  it('records signed failed-payment events without granting access', async () => {
    const body = JSON.stringify({
      type: 'PAYMENT_FAILED_WEBHOOK',
      data: {
        order: { order_id: providerOrderId, order_currency: 'INR' },
        payment: { cf_payment_id: 'payment-456', payment_status: 'FAILED', payment_amount: 99, payment_currency: 'INR' },
      },
    });
    const response = await POST(request(body));

    expect(response.status).toBe(200);
    expect(mocks.persistCashfreePaymentEvent).toHaveBeenCalledWith(admin, expect.objectContaining({
      eventId: 'cashfree-event-1',
      eventType: 'PAYMENT_FAILED_WEBHOOK',
      providerOrderId,
      paymentStatus: 'FAILED',
      amountPaise: 9900,
    }));
    expect(mocks.verifyCashfreePaymentAndPersist).not.toHaveBeenCalled();
  });
});
