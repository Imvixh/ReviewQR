import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/env';
import { getCashfreeConfig, rupeesToPaise, verifyCashfreeWebhookSignature } from '@/lib/payments/cashfree';
import { persistCashfreePaymentEvent, verifyCashfreePaymentAndPersist } from '@/lib/payments/process-cashfree';

export const runtime = 'nodejs';

const MAX_WEBHOOK_BYTES = 64 * 1024;
type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;

async function readLimitedBody(request: Request): Promise<string | null> {
  const lengthHeader = Number(request.headers.get('content-length') || 0);
  if (lengthHeader > MAX_WEBHOOK_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_WEBHOOK_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

export async function POST(request: Request): Promise<NextResponse> {
  const config = getCashfreeConfig();
  if (!config || !isSupabaseConfigured) {
    return NextResponse.json({ code: 'WEBHOOK_UNAVAILABLE' }, { status: 503 });
  }

  let rawBody: string | null;
  try {
    rawBody = await readLimitedBody(request);
  } catch {
    return NextResponse.json({ code: 'INVALID_WEBHOOK' }, { status: 400 });
  }
  if (rawBody === null) return NextResponse.json({ code: 'WEBHOOK_TOO_LARGE' }, { status: 413 });

  const timestamp = request.headers.get('x-webhook-timestamp');
  const signature = request.headers.get('x-webhook-signature');
  if (!verifyCashfreeWebhookSignature(signature, timestamp, rawBody, config.clientSecret)) {
    return NextResponse.json({ code: 'INVALID_WEBHOOK_SIGNATURE' }, { status: 401 });
  }

  let payload: JsonRecord | null;
  try {
    payload = record(JSON.parse(rawBody));
  } catch {
    return NextResponse.json({ code: 'INVALID_WEBHOOK_JSON' }, { status: 400 });
  }
  const data = record(payload?.data);
  const order = record(data?.order);
  const payment = record(data?.payment);
  const eventType = typeof payload?.type === 'string' ? payload.type : '';
  const providerOrderId = typeof order?.order_id === 'string' ? order.order_id : '';
  if (!payload || !eventType || !/^rev_[a-f0-9]{32}$/.test(providerOrderId)) {
    return NextResponse.json({ code: 'INVALID_WEBHOOK_PAYLOAD' }, { status: 400 });
  }

  const rawEventKey = request.headers.get('x-idempotency-key');
  const eventId = rawEventKey && rawEventKey.length <= 200
    ? rawEventKey
    : createHash('sha256').update(rawBody).digest('hex');

  if (!['PAYMENT_SUCCESS_WEBHOOK', 'PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK'].includes(eventType)) {
    if (!eventType.startsWith('REFUND_') && !eventType.startsWith('CHARGEBACK_') && !eventType.startsWith('DISPUTE_')) {
      return NextResponse.json({ ok: true, ignored: true });
    }
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ code: 'WEBHOOK_UNAVAILABLE' }, { status: 503 });
  }

  const providerPaymentId = typeof payment?.cf_payment_id === 'string' || typeof payment?.cf_payment_id === 'number'
    ? String(payment.cf_payment_id)
    : null;
  const paymentStatus = typeof payment?.payment_status === 'string' ? payment.payment_status : '';
  const paymentAmount = rupeesToPaise(payment?.payment_amount);
  const currency = typeof payment?.payment_currency === 'string'
    ? payment.payment_currency
    : typeof order?.order_currency === 'string' ? order.order_currency : null;
  const eventTime = typeof payload.event_time === 'string' ? payload.event_time : null;

  if (eventType === 'PAYMENT_SUCCESS_WEBHOOK') {
    if (!providerPaymentId) return NextResponse.json({ code: 'INVALID_WEBHOOK_PAYLOAD' }, { status: 400 });
    const result = await verifyCashfreePaymentAndPersist(admin, {
      eventId,
      eventType,
      providerOrderId,
      providerPaymentId,
      expectedWebhookAmountPaise: paymentAmount,
      expectedWebhookCurrency: currency,
      eventTime,
      source: 'webhook',
    });
    if (!result.ok || result.status === 'pending') {
      return NextResponse.json({ code: 'PAYMENT_STATUS_UNCONFIRMED' }, { status: 503 });
    }
    return NextResponse.json({ ok: true, status: result.status });
  }

  const result = await persistCashfreePaymentEvent(admin, {
    eventId,
    eventType,
    providerOrderId,
    providerPaymentId,
    paymentStatus: paymentStatus || eventType,
    amountPaise: paymentAmount,
    currency,
    eventTime,
    metadata: { verification_source: 'cashfree_signed_webhook' },
  });
  if (!result.ok) return NextResponse.json({ code: 'PAYMENT_EVENT_UNAVAILABLE' }, { status: 503 });
  return NextResponse.json({ ok: true, status: result.status });
}
