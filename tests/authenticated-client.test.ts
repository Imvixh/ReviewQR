import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createCookieClient: vi.fn(),
  createBearerClient: vi.fn(),
}));

vi.mock('../src/lib/supabase/server', () => ({ createClient: mocks.createCookieClient }));
vi.mock('../src/lib/supabase/env', () => ({
  isSupabaseConfigured: true,
  supabasePublishableKey: 'public-test-key',
  supabaseUrl: 'https://supabase.example.test',
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createBearerClient }));

import { getAuthenticatedClient } from '../src/lib/supabase/authenticated-client';

describe('getAuthenticatedClient bearer fallback', () => {
  beforeEach(() => vi.clearAllMocks());

  it('validates the explicit bearer token and returns a token-scoped client', async () => {
    const user = { id: 'user-1', email: 'user@example.test' };
    const bearerClient = { auth: { getUser: vi.fn(async (token: string) => ({ data: { user }, error: null, token })) } };
    mocks.createBearerClient.mockReturnValue(bearerClient);

    const result = await getAuthenticatedClient('Bearer verified-access-token');

    expect(result).toMatchObject({ ok: true, user });
    expect(mocks.createBearerClient).toHaveBeenCalledWith(
      'https://supabase.example.test',
      'public-test-key',
      expect.objectContaining({ global: { headers: { Authorization: 'Bearer verified-access-token' } } })
    );
    expect(bearerClient.auth.getUser).toHaveBeenCalledWith('verified-access-token');
    expect(mocks.createCookieClient).not.toHaveBeenCalled();
  });

  it('falls back to the SSR cookie session if the explicit bearer token is invalid', async () => {
    const user = { id: 'cookie-user', email: 'cookie@example.test' };
    const bearerClient = { auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: new Error('invalid token') })) } };
    const cookieClient = { auth: { getUser: vi.fn(async () => ({ data: { user }, error: null })) } };
    mocks.createBearerClient.mockReturnValue(bearerClient);
    mocks.createCookieClient.mockResolvedValue(cookieClient);

    const result = await getAuthenticatedClient('Bearer invalid-token');

    expect(result).toMatchObject({ ok: true, user });
    expect(mocks.createCookieClient).toHaveBeenCalledOnce();
  });
});
