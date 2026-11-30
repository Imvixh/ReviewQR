import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BILLING_PLANS,
  computePeriodEnd,
  isSubscriptionActive,
} from '../src/lib/billing/plans';

const TEST_APP_ID = 'test-app-id-placeholder';
const TEST_SECRET_KEY = 'test-secret-key-placeholder';

async function loadCashfreeHelpers() {
  vi.resetModules();
  process.env.CASHFREE_APP_ID = TEST_APP_ID;
  process.env.CASHFREE_SECRET_KEY = TEST_SECRET_KEY;
  delete process.env.CASHFREE_ENV;
  return import('../src/lib/billing/cashfree');
}

afterEach(() => {
  delete process.env.CASHFREE_APP_ID;
  delete process.env.CASHFREE_SECRET_KEY;
  delete process.env.CASHFREE_ENV;
});

describe('billing plans', () => {
  it('prices the confirmed plans in paise', () => {
    expect(BILLING_PLANS.monthly.amountPaise).toBe(9900);
    expect(BILLING_PLANS.monthly.amountInr).toBe(99);
    expect(BILLING_PLANS.yearly.amountPaise).toBe(99900);
    expect(BILLING_PLANS.yearly.amountInr).toBe(999);
  });

  it('computes monthly and yearly period ends', () => {
    const start = new Date('2026-12-01T00:00:00.000Z');
    expect(computePeriodEnd('monthly', start).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z'
    );
    expect(computePeriodEnd('yearly', start).toISOString()).toBe(
      '2027-12-01T00:00:00.000Z'
    );
  });
});

describe('subscription active status (paid download gate)', () => {
  const now = new Date('2026-12-15T00:00:00.000Z');

  it('allows access only for an active, unexpired subscription', () => {
    expect(
      isSubscriptionActive(
        { status: 'active', current_period_end: '2027-01-01T00:00:00.000Z' },
        now
      )
    ).toBe(true);
  });

  it('denies created, failed, expired and missing subscriptions', () => {
    expect(
      isSubscriptionActive(
        { status: 'created', current_period_end: '2027-01-01T00:00:00.000Z' },
        now
      )
    ).toBe(false);
    expect(
      isSubscriptionActive(
        { status: 'failed', current_period_end: '2027-01-01T00:00:00.000Z' },
        now
      )
    ).toBe(false);
    expect(
      isSubscriptionActive(
        { status: 'active', current_period_end: '2026-12-01T00:00:00.000Z' },
        now
      )
    ).toBe(false);
    expect(isSubscriptionActive(null, now)).toBe(false);
    expect(isSubscriptionActive({ status: 'active', current_period_end: null }, now)).toBe(
      false
    );
  });
});

describe('cashfree webhook signature verification', () => {
  it('accepts a valid webhook signature and rejects tampering', async () => {
    const { verifyWebhookSignature } = await loadCashfreeHelpers();
    const timestamp = '1764567890000';
    const rawBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: { order: { order_id: 'revily_test_1' } },
    });
    const signature = createHmac('sha256', TEST_SECRET_KEY)
      .update(`${timestamp}${rawBody}`)
      .digest('base64');

    expect(verifyWebhookSignature(rawBody, signature, timestamp)).toBe(true);
    expect(verifyWebhookSignature(`${rawBody} `, signature, timestamp)).toBe(false);
    expect(verifyWebhookSignature(rawBody, signature, '1764567899999')).toBe(false);
    expect(verifyWebhookSignature(rawBody, '', timestamp)).toBe(false);
  });

  it('reports configuration only when app id and secret are present', async () => {
    const helpers = await loadCashfreeHelpers();
    expect(helpers.isCashfreeConfigured()).toBe(true);
    delete process.env.CASHFREE_SECRET_KEY;
    expect(helpers.isCashfreeConfigured()).toBe(false);
  });

  it('defaults to the sandbox base URL and switches to production by env', async () => {
    const helpers = await loadCashfreeHelpers();
    expect(helpers.getCashfreeEnv()).toBe('sandbox');
    expect(helpers.getCashfreeBaseUrl()).toBe('https://sandbox.cashfree.com/pg');
    expect(helpers.getCashfreeBaseUrl('production')).toBe(
      'https://api.cashfree.com/pg'
    );
    expect(helpers.CASHFREE_API_VERSION).toBe('2025-01-01');
  });

  it('generates Cashfree-safe order ids', async () => {
    const { generateOrderId } = await loadCashfreeHelpers();
    const id = generateOrderId('123e4567-e89b-12d3-a456-426614174000');
    expect(id).toMatch(/^[a-zA-Z0-9_-]{3,45}$/);
    expect(id.startsWith('revily_123e4567_')).toBe(true);
  });
});
