import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  cashfreeRequest,
  getCashfreeConfig,
  getCashfreeConfigMissing,
  getCashfreeMode,
} from '../src/lib/payments/cashfree';

function stubCredentials() {
  vi.stubEnv('CASHFREE_CLIENT_ID', 'test-client-id');
  vi.stubEnv('CASHFREE_CLIENT_SECRET', 'test-client-secret');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://www.revvly.in');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Cashfree environment selection', () => {
  it('defaults to sandbox when CASHFREE_ENVIRONMENT is not set', () => {
    stubCredentials();
    vi.stubEnv('CASHFREE_ENVIRONMENT', '');

    expect(getCashfreeMode()).toBe('sandbox');
    expect(getCashfreeConfig()).toMatchObject({
      mode: 'sandbox',
      apiBaseUrl: 'https://sandbox.cashfree.com',
      appOrigin: 'https://www.revvly.in',
    });
    expect(getCashfreeConfigMissing()).toEqual([]);
  });

  it('selects the production API base when CASHFREE_ENVIRONMENT=production', () => {
    stubCredentials();
    vi.stubEnv('CASHFREE_ENVIRONMENT', 'production');

    expect(getCashfreeMode()).toBe('production');
    expect(getCashfreeConfig()).toMatchObject({
      mode: 'production',
      apiBaseUrl: 'https://api.cashfree.com',
      appOrigin: 'https://www.revvly.in',
    });
    expect(getCashfreeConfigMissing()).toEqual([]);
  });

  it('rejects unknown environments and reports the expected values', () => {
    stubCredentials();
    vi.stubEnv('CASHFREE_ENVIRONMENT', 'live');

    expect(getCashfreeMode()).toBeNull();
    expect(getCashfreeConfig()).toBeNull();
    expect(getCashfreeConfigMissing()).toContain('CASHFREE_ENVIRONMENT (must be sandbox or production)');
  });

  it('calls the API base that matches the configured mode', async () => {
    stubCredentials();
    const fetchMock = vi.fn(async (_url: string, _init?: unknown) => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    }));
    vi.stubGlobal('fetch', fetchMock);

    vi.stubEnv('CASHFREE_ENVIRONMENT', 'sandbox');
    const sandboxConfig = getCashfreeConfig();
    expect(sandboxConfig).not.toBeNull();
    await cashfreeRequest(sandboxConfig!, '/orders', { method: 'POST', body: '{}' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://sandbox.cashfree.com/pg/orders');

    vi.stubEnv('CASHFREE_ENVIRONMENT', 'production');
    const productionConfig = getCashfreeConfig();
    expect(productionConfig).not.toBeNull();
    await cashfreeRequest(productionConfig!, '/orders', { method: 'POST', body: '{}' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.cashfree.com/pg/orders');
  });
});
