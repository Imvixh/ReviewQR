import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateClient, mockResolveEntitlement } = vi.hoisted(() => ({
  mockCreateClient: vi.fn(),
  mockResolveEntitlement: vi.fn(),
}));

vi.mock('../src/lib/supabase/server', () => ({ createClient: mockCreateClient }));
vi.mock('../src/lib/supabase/env', () => ({ isSupabaseConfigured: true }));
vi.mock('../src/lib/subscriptions/entitlements', () => ({ resolveSubscriptionEntitlement: mockResolveEntitlement }));

import { POST as prepareDownload } from '../src/app/api/qr-downloads/route';
import { GET as deliverFile } from '../src/app/api/qr-downloads/[id]/file/route';
import { POST as completeDownload } from '../src/app/api/qr-downloads/[id]/complete/route';
import { GET as getSubscriptionAccess } from '../src/app/api/subscription/access/route';

const routeContext = { params: Promise.resolve({ id: '2e1d7f8b-f2e2-45d9-bae1-3ac8db9d7560' }) };
const request = (url: string, method = 'POST') => new Request(url, { method });

function clientFor(user: { id: string } | null) {
  return {
    auth: { getUser: vi.fn(async () => ({ data: { user }, error: null })) },
    from: vi.fn(() => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        lte: () => builder,
        gt: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      return builder;
    }),
  };
}

describe('QR download subscription gates', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires a signed-in account before preparing or delivering a PNG download', async () => {
    mockCreateClient.mockResolvedValue(clientFor(null));
    const responses = await Promise.all([
      prepareDownload(request('https://example.test/api/qr-downloads')),
      deliverFile(request('https://example.test/file', 'GET') as never, routeContext),
      completeDownload(request('https://example.test/complete') as never, routeContext),
      getSubscriptionAccess(request('https://example.test/api/subscription/access', 'GET')),
    ]);

    expect(responses.map((response) => response.status)).toEqual([401, 401, 401, 401]);
  });

  it('denies every export path when the account has no active subscription', async () => {
    mockCreateClient.mockResolvedValue(clientFor({ id: 'user-1' }));
    mockResolveEntitlement.mockResolvedValue({ status: 'inactive' });
    const responses = await Promise.all([
      prepareDownload(request('https://example.test/api/qr-downloads')),
      deliverFile(request('https://example.test/file', 'GET') as never, routeContext),
      completeDownload(request('https://example.test/complete') as never, routeContext),
      getSubscriptionAccess(request('https://example.test/api/subscription/access', 'GET')),
    ]);
    const payloads = await Promise.all(responses.map((response) => response.json()));

    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403]);
    expect(payloads.every((payload) => payload.code === 'SUBSCRIPTION_REQUIRED')).toBe(true);
  });

  it('reports access for an active subscription', async () => {
    mockCreateClient.mockResolvedValue(clientFor({ id: 'user-1' }));
    mockResolveEntitlement.mockResolvedValue({
      status: 'active',
      plan: 'monthly',
      periodEnd: '2026-12-25T00:00:00.000Z',
    });

    const response = await getSubscriptionAccess(request('https://example.test/api/subscription/access', 'GET'));
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ ok: true, plan: 'monthly' });
  });
});
