import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { mockGetAuthenticatedClient, mockResolveEntitlement, mockCreateQr } = vi.hoisted(() => ({
  mockGetAuthenticatedClient: vi.fn(),
  mockResolveEntitlement: vi.fn(),
  mockCreateQr: vi.fn(),
}));

vi.mock('../src/lib/supabase/authenticated-client', () => ({
  getAuthenticatedClient: mockGetAuthenticatedClient,
}));
vi.mock('../src/lib/subscriptions/entitlements', () => ({
  resolveSubscriptionEntitlement: mockResolveEntitlement,
}));
vi.mock('../src/lib/qr-create-server', () => ({
  createQrCodeWithQuota: mockCreateQr,
}));

import { decideQrExportQuota } from '../src/lib/subscriptions/export-quota';
import type { SubscriptionEntitlement } from '../src/lib/subscriptions/entitlements';
import { POST as authorizeExport } from '../src/app/api/subscription/export/route';

const activeMonthly = (remaining: number): SubscriptionEntitlement => ({
  status: 'active',
  plan: 'monthly',
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2027-01-01T00:00:00.000Z',
  qrCreationLimit: 1,
  qrCreationsUsed: 1 - remaining,
  qrCreationsRemaining: remaining,
});

describe('QR export quota decision', () => {
  it('blocks a new design when the plan quota is used up', () => {
    expect(decideQrExportQuota(activeMonthly(0), false)).toMatchObject({
      allowed: false,
      code: 'QR_QUOTA_EXCEEDED',
    });
  });

  it('allows a new design and consumes exactly one creation when quota remains', () => {
    expect(decideQrExportQuota(activeMonthly(1), false)).toEqual({
      allowed: true,
      consumesCreation: true,
    });
  });

  it('keeps re-export of the same already-created QR free even when quota is used up', () => {
    expect(decideQrExportQuota(activeMonthly(0), true)).toEqual({
      allowed: true,
      consumesCreation: false,
    });
  });

  it('fails closed without an active subscription', () => {
    const inactive: SubscriptionEntitlement = {
      status: 'inactive',
      plan: null,
      periodStart: null,
      periodEnd: null,
      qrCreationLimit: 0,
      qrCreationsUsed: 0,
      qrCreationsRemaining: 0,
    };
    expect(decideQrExportQuota(inactive, false)).toMatchObject({
      allowed: false,
      code: 'SUBSCRIPTION_REQUIRED',
    });
    expect(decideQrExportQuota(inactive, true)).toMatchObject({
      allowed: false,
      code: 'SUBSCRIPTION_REQUIRED',
    });
  });
});

const designBody = {
  placementName: 'Tabletop Standee',
  headline: 'Review us on Google',
  accentColor: '#005BBF',
  preset: 'minimal-white',
  geometry: 'classic',
  centerEmblem: 'google-g',
  destinationMode: 'guided',
};

const linkedQrId = '2e1d7f8b-f2e2-45d9-bae1-3ac8db9d7560';

function authClient(linkedRow: unknown) {
  return {
    ok: true,
    user: { id: 'user-1' },
    supabase: {
      from: vi.fn(() => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          maybeSingle: async () => ({ data: linkedRow, error: null }),
        };
        return builder;
      }),
    },
  };
}

function exportRequest(body: Record<string, unknown>) {
  return new Request('https://example.test/api/subscription/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/subscription/export quota enforcement', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocks a new design with QR_QUOTA_EXCEEDED and creates nothing when quota is used up', async () => {
    mockGetAuthenticatedClient.mockResolvedValue(authClient(null));
    mockResolveEntitlement.mockResolvedValue(activeMonthly(0));

    const response = await authorizeExport(exportRequest(designBody));
    const payload = await response.json();

    expect(response.status).toBe(409);
    expect(payload.code).toBe('QR_QUOTA_EXCEEDED');
    expect(payload.qrCreationsRemaining).toBe(0);
    expect(mockCreateQr).not.toHaveBeenCalled();
  });

  it('consumes exactly one creation on the first export of a new design', async () => {
    mockGetAuthenticatedClient.mockResolvedValue(authClient(null));
    mockResolveEntitlement.mockResolvedValue(activeMonthly(1));
    mockCreateQr.mockResolvedValue({
      ok: true,
      qr: { id: linkedQrId, publicToken: 'token-1' },
      business: { id: 'business-1' },
    });

    const response = await authorizeExport(exportRequest(designBody));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({ ok: true, consumedCreation: true });
    expect(payload.qr.id).toBe(linkedQrId);
    expect(mockCreateQr).toHaveBeenCalledTimes(1);
  });

  it('does not double-count re-export of the same already-created QR', async () => {
    mockGetAuthenticatedClient.mockResolvedValue(
      authClient({ id: linkedQrId, token: 'token-1', owner_id: 'user-1' })
    );
    mockResolveEntitlement.mockResolvedValue(activeMonthly(0));

    const response = await authorizeExport(
      exportRequest({ ...designBody, qrCodeId: linkedQrId, qrToken: 'token-1' })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ ok: true, consumedCreation: false, qrCodeId: linkedQrId });
    expect(mockCreateQr).not.toHaveBeenCalled();
  });

  it('rejects a linked QR reference that belongs to another user', async () => {
    mockGetAuthenticatedClient.mockResolvedValue(
      authClient({ id: linkedQrId, token: 'token-1', owner_id: 'someone-else' })
    );
    mockResolveEntitlement.mockResolvedValue(activeMonthly(1));

    const response = await authorizeExport(
      exportRequest({ ...designBody, qrCodeId: linkedQrId, qrToken: 'token-1' })
    );

    expect(response.status).toBe(400);
    expect(mockCreateQr).not.toHaveBeenCalled();
  });

  it('fails closed with QR_CREATION_BUSINESS_REQUIRED when no business is saved', async () => {
    mockGetAuthenticatedClient.mockResolvedValue(authClient(null));
    mockResolveEntitlement.mockResolvedValue(activeMonthly(1));
    mockCreateQr.mockResolvedValue({ ok: false, code: 'BUSINESS_NOT_FOUND', status: 404 });

    const response = await authorizeExport(exportRequest(designBody));
    const payload = await response.json();

    expect(response.status).toBe(409);
    expect(payload.code).toBe('QR_CREATION_BUSINESS_REQUIRED');
  });
});
