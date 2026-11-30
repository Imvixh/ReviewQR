import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/env';
import { isCashfreeConfigured, verifyWebhookSignature } from '@/lib/billing/cashfree';
import {
  activateSubscriptionByOrderId,
  markSubscriptionFailedByOrderId,
} from '@/lib/billing/subscription';

export const runtime = 'nodejs';

interface CashfreeWebhookEvent {
  type?: string;
  data?: {
    order?: {
      order_id?: string;
    };
    payment?: {
      cf_payment_id?: number | string;
      payment_status?: string;
    };
  };
}

/**
 * Cashfree webhook receiver — the server-to-server source of truth for
 * subscription activation. The signature is verified first:
 * Base64(HMAC-SHA256(x-webhook-timestamp + rawBody, CASHFREE_SECRET_KEY)).
 * Configure this URL (/api/billing/webhook) in the Cashfree dashboard
 * (Payment Gateway → Developers → Webhooks) for payment events.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!isCashfreeConfigured()) {
    return NextResponse.json({ code: 'WEBHOOK_NOT_CONFIGURED' }, { status: 503 });
  }
  if (!isSupabaseConfigured) {
    return NextResponse.json({ code: 'SUPABASE_NOT_CONFIGURED' }, { status: 503 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get('x-webhook-signature') || '';
  const timestamp = request.headers.get('x-webhook-timestamp') || '';
  if (!verifyWebhookSignature(rawBody, signature, timestamp)) {
    return NextResponse.json({ code: 'SIGNATURE_MISMATCH' }, { status: 400 });
  }

  let event: CashfreeWebhookEvent;
  try {
    event = JSON.parse(rawBody) as CashfreeWebhookEvent;
  } catch {
    return NextResponse.json({ code: 'INVALID_BODY' }, { status: 400 });
  }

  const orderId = event.data?.order?.order_id || '';
  const paymentId =
    event.data?.payment?.cf_payment_id != null
      ? String(event.data.payment.cf_payment_id)
      : '';

  try {
    const admin = createAdminClient();
    if (event.type === 'PAYMENT_SUCCESS_WEBHOOK' && orderId) {
      await activateSubscriptionByOrderId(admin, orderId, paymentId || orderId);
    } else if (event.type === 'PAYMENT_FAILED_WEBHOOK' && orderId) {
      await markSubscriptionFailedByOrderId(admin, orderId);
    }
    // PAYMENT_USER_DROPPED_WEBHOOK and other event types: acknowledged, no-op.
  } catch (error) {
    console.error('Failed to process Cashfree webhook:', error);
    // Return 500 so Cashfree retries delivery instead of dropping the event.
    return NextResponse.json({ code: 'WEBHOOK_PROCESSING_FAILED' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
