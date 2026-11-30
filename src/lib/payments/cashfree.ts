import 'server-only';

export { verifyCashfreeWebhookSignature, rupeesToPaise } from './cashfree-crypto';

export const CASHFREE_API_VERSION = '2026-01-01';

export type CashfreeMode = 'sandbox' | 'production';

const CASHFREE_API_BASE_URLS: Record<CashfreeMode, string> = {
  sandbox: 'https://sandbox.cashfree.com',
  production: 'https://api.cashfree.com',
};

/** The configured Cashfree environment; sandbox unless CASHFREE_ENVIRONMENT says otherwise. */
export function getCashfreeMode(): CashfreeMode | null {
  const raw = (process.env.CASHFREE_ENVIRONMENT || 'sandbox').toLowerCase();
  return raw === 'sandbox' || raw === 'production' ? raw : null;
}

export type CashfreeConfig = {
  mode: CashfreeMode;
  apiBaseUrl: string;
  clientId: string;
  clientSecret: string;
  appOrigin: string;
};

/** Names of the env settings that currently block checkout — names only, never values. */
export function getCashfreeConfigMissing(): string[] {
  const missing: string[] = [];
  if (!getCashfreeMode()) missing.push('CASHFREE_ENVIRONMENT (must be sandbox or production)');
  if (!process.env.CASHFREE_CLIENT_ID) missing.push('CASHFREE_CLIENT_ID');
  if (!process.env.CASHFREE_CLIENT_SECRET) missing.push('CASHFREE_CLIENT_SECRET');
  const configuredOrigin = process.env.NEXT_PUBLIC_APP_URL;
  if (!configuredOrigin) {
    missing.push('NEXT_PUBLIC_APP_URL');
  } else {
    try {
      const url = new URL(configuredOrigin);
      if (
        url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash ||
        ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
      ) missing.push('NEXT_PUBLIC_APP_URL (must be a public https:// origin with no path)');
    } catch {
      missing.push('NEXT_PUBLIC_APP_URL (must be a public https:// origin with no path)');
    }
  }
  return missing;
}

export function getCashfreeConfig(): CashfreeConfig | null {
  const mode = getCashfreeMode();
  if (!mode) return null;
  const clientId = process.env.CASHFREE_CLIENT_ID;
  const clientSecret = process.env.CASHFREE_CLIENT_SECRET;
  const configuredOrigin = process.env.NEXT_PUBLIC_APP_URL;
  if (!clientId || !clientSecret || !configuredOrigin) return null;

  try {
    const url = new URL(configuredOrigin);
    if (
      url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash ||
      ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
    ) return null;
    return { mode, apiBaseUrl: CASHFREE_API_BASE_URLS[mode], clientId, clientSecret, appOrigin: url.origin };
  } catch {
    return null;
  }
}

export async function cashfreeRequest<T>(
  config: CashfreeConfig,
  path: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const response = await fetch(`${config.apiBaseUrl}/pg${path}`, {
    ...init,
    cache: 'no-store',
    signal: init.signal || AbortSignal.timeout(10_000),
    headers: {
      'x-api-version': CASHFREE_API_VERSION,
      'x-client-id': config.clientId,
      'x-client-secret': config.clientSecret,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  let data: T | null = null;
  try {
    data = await response.json() as T;
  } catch {
    data = null;
  }
  return { ok: response.ok, status: response.status, data };
}
