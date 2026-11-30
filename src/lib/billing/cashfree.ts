import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Server-side Cashfree Payment Gateway helpers (REST API, no SDK dependency).
 * Docs: https://www.cashfree.com/docs/api-reference/payments — Create Order
 * (POST /pg/orders), Get Order (GET /pg/orders/{order_id}), and the webhook
 * signature scheme (x-webhook-signature / x-webhook-timestamp headers).
 *
 * Secrets are read only from server environment variables (see .env.example)
 * and are never exposed to browser code. Cashfree checkout on the browser
 * needs only the payment_session_id returned by the checkout route plus the
 * environment mode ('sandbox' | 'production') — never the secret key.
 */

export const CASHFREE_API_VERSION = '2025-01-01';

export type CashfreeEnv = 'sandbox' | 'production';

/** CASHFREE_ENV selects the gateway environment; anything unset/invalid is sandbox. */
export function getCashfreeEnv(): CashfreeEnv {
  return process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';
}

export function getCashfreeBaseUrl(env: CashfreeEnv = getCashfreeEnv()): string {
  return env === 'production'
    ? 'https://api.cashfree.com/pg'
    : 'https://sandbox.cashfree.com/pg';
}

export function isCashfreeConfigured(): boolean {
  return Boolean(process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY);
}

function cashfreeHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-api-version': CASHFREE_API_VERSION,
    'x-client-id': process.env.CASHFREE_APP_ID as string,
    'x-client-secret': process.env.CASHFREE_SECRET_KEY as string,
  };
}

/**
 * Our own order id for a purchase attempt. Cashfree requires 3–45 chars of
 * alphanumerics, underscores or hyphens, unique per order.
 */
export function generateOrderId(userId: string): string {
  return `revily_${userId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}_${Date.now().toString(36)}`;
}

export interface CashfreeOrder {
  cf_order_id?: number;
  order_id: string;
  order_amount?: number;
  order_currency?: string;
  order_status: string; // 'ACTIVE' | 'PAID' | 'EXPIRED' | 'TERMINATED' | ...
  payment_session_id?: string;
}

export interface CreateCashfreeOrderInput {
  orderId: string;
  amountInr: number;
  customer: {
    id: string;
    email?: string | null;
    phone?: string | null;
    name?: string | null;
  };
  returnUrl: string;
  notifyUrl?: string;
  note: string;
}

/** Creates a Cashfree order and returns it (with payment_session_id). */
export async function createCashfreeOrder(
  input: CreateCashfreeOrderInput
): Promise<CashfreeOrder> {
  if (!isCashfreeConfigured()) throw new Error('CASHFREE_NOT_CONFIGURED');
  const response = await fetch(`${getCashfreeBaseUrl()}/orders`, {
    method: 'POST',
    headers: cashfreeHeaders(),
    body: JSON.stringify({
      order_id: input.orderId,
      order_amount: input.amountInr,
      order_currency: 'INR',
      customer_details: {
        customer_id: input.customer.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50),
        customer_email: input.customer.email || undefined,
        // Cashfree requires a phone for the customer; fall back to a clearly
        // generic number when the account has none on file.
        customer_phone: input.customer.phone || '9999999999',
        customer_name: input.customer.name || undefined,
      },
      order_meta: {
        return_url: input.returnUrl,
        ...(input.notifyUrl ? { notify_url: input.notifyUrl } : {}),
      },
      order_note: input.note,
    }),
  });
  if (!response.ok) {
    throw new Error(`CASHFREE_CREATE_ORDER_FAILED_${response.status}`);
  }
  return (await response.json()) as CashfreeOrder;
}

/** Fetches the current state of a Cashfree order (server-side verification). */
export async function fetchCashfreeOrder(orderId: string): Promise<CashfreeOrder> {
  if (!isCashfreeConfigured()) throw new Error('CASHFREE_NOT_CONFIGURED');
  const response = await fetch(
    `${getCashfreeBaseUrl()}/orders/${encodeURIComponent(orderId)}`,
    { headers: cashfreeHeaders() }
  );
  if (!response.ok) {
    throw new Error(`CASHFREE_FETCH_ORDER_FAILED_${response.status}`);
  }
  return (await response.json()) as CashfreeOrder;
}

interface CashfreePayment {
  cf_payment_id?: number | string;
  payment_status?: string;
}

/**
 * Best-effort: the Cashfree payment id of the successful payment on an order,
 * recorded on the subscription row for support/reconciliation. Returns null
 * when the payments list cannot be read — order status is the source of truth.
 */
export async function fetchSuccessfulPaymentId(orderId: string): Promise<string | null> {
  try {
    const response = await fetch(
      `${getCashfreeBaseUrl()}/orders/${encodeURIComponent(orderId)}/payments`,
      { headers: cashfreeHeaders() }
    );
    if (!response.ok) return null;
    const payments = (await response.json()) as CashfreePayment[];
    const success = payments.find((p) => p.payment_status === 'SUCCESS');
    return success?.cf_payment_id != null ? String(success.cf_payment_id) : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Cashfree webhook delivery. Per Cashfree docs the signature is
 * Base64(HMAC-SHA256(x-webhook-timestamp + rawBody, clientSecret)) — computed
 * over the exact raw body, never a re-serialised payload.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  timestamp: string
): boolean {
  const secret = process.env.CASHFREE_SECRET_KEY;
  if (!secret || !rawBody || !signature || !timestamp) return false;
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}${rawBody}`)
    .digest('base64');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const candidate = Buffer.from(signature, 'utf8');
  return (
    expectedBuffer.length === candidate.length &&
    timingSafeEqual(expectedBuffer, candidate)
  );
}
