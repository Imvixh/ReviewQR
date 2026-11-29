import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { resolveSubscriptionEntitlement } from '../src/lib/subscriptions/entitlements';
import { isSubscriptionPlanKey, SUBSCRIPTION_PLANS } from '../src/lib/subscriptions/plans';

function query(response: unknown) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    gte: vi.fn(() => builder),
    gt: vi.fn(() => builder),
    lte: vi.fn(() => builder),
    lt: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => response),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(response).then(resolve),
  };
  return builder;
}

function supabaseMock(subscriptionResponse: unknown, qrCountResponse: unknown) {
  return {
    from: vi.fn((table: string) =>
      table === 'subscriptions' ? query(subscriptionResponse) : query(qrCountResponse)
    ),
  };
}

describe('subscription plan configuration', () => {
  it('keeps confirmed amounts, periods, and QR quotas in server configuration', () => {
    expect(SUBSCRIPTION_PLANS.monthly).toMatchObject({
      pricePaise: 9900,
      currency: 'INR',
      durationMonths: 1,
      qrCreationLimit: 2,
    });
    expect(SUBSCRIPTION_PLANS.annual).toMatchObject({
      pricePaise: 99900,
      currency: 'INR',
      durationYears: 1,
      qrCreationLimit: 5,
    });
  });

  it('recognizes only the configured plan keys', () => {
    expect(isSubscriptionPlanKey('monthly')).toBe(true);
    expect(isSubscriptionPlanKey('annual')).toBe(true);
    expect(isSubscriptionPlanKey('trial')).toBe(false);
    expect(isSubscriptionPlanKey('lifetime')).toBe(false);
  });
});

describe('server-side subscription entitlement resolver', () => {
  const now = new Date('2026-11-25T12:00:00.000Z');
  const activeAnnual = {
    data: {
      id: 'subscription-1',
      plan_key: 'annual',
      period_start: '2026-01-01T00:00:00.000Z',
      period_end: '2027-01-01T00:00:00.000Z',
    },
    error: null,
  };

  it('returns the active plan and usage calculated from persisted QR creation timestamps', async () => {
    const client = supabaseMock(activeAnnual, { count: 2, error: null });

    const result = await resolveSubscriptionEntitlement(client as never, 'user-1', now);

    expect(result).toEqual({
      status: 'active',
      plan: 'annual',
      periodStart: activeAnnual.data.period_start,
      periodEnd: activeAnnual.data.period_end,
      qrCreationLimit: 5,
      qrCreationsUsed: 2,
      qrCreationsRemaining: 3,
    });
  });

  it('returns inactive when there is no active subscription in the current period', async () => {
    const client = supabaseMock({ data: null, error: null }, { count: null, error: null });

    const result = await resolveSubscriptionEntitlement(client as never, 'user-1', now);

    expect(result.status).toBe('inactive');
    expect(client.from).toHaveBeenCalledTimes(1);
  });

  it('fails closed when subscription or QR usage reads fail', async () => {
    const subscriptionFailure = supabaseMock(
      { data: null, error: new Error('database unavailable') },
      { count: null, error: null }
    );
    const usageFailure = supabaseMock(activeAnnual, { count: null, error: new Error('count failed') });

    await expect(
      resolveSubscriptionEntitlement(subscriptionFailure as never, 'user-1', now)
    ).resolves.toMatchObject({ status: 'unavailable' });
    await expect(
      resolveSubscriptionEntitlement(usageFailure as never, 'user-1', now)
    ).resolves.toMatchObject({ status: 'unavailable' });
  });
});
