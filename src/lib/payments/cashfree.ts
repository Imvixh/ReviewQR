import 'server-only';

export { verifyCashfreeWebhookSignature, rupeesToPaise } from './cashfree-crypto';

export const CASHFREE_API_VERSION = '2026-01-01';
export const CASHFREE_MODE = 'sandbox' as const;

export type CashfreeConfig = {
  clientId: string;
  clientSecret: string;
  appOrigin: string;
};

export function getCashfreeConfig(): CashfreeConfig | null {
  if ((process.env.CASHFREE_ENVIRONMENT || 'sandbox').toLowerCase() !== 'sandbox') return null;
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
    return { clientId, clientSecret, appOrigin: url.origin };
  } catch {
    return null;
  }
}

export async function cashfreeRequest<T>(
  config: CashfreeConfig,
  path: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const response = await fetch(`https://sandbox.cashfree.com/pg${path}`, {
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
