import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { cashfreeRequest, getCashfreeConfig, rupeesToPaise } from './cashfree';

type ProviderPayment = {
  cf_payment_id?: unknown;
  order_id?: unknown;
  payment_status?: unknown;
  payment_amount?: unknown;
  payment_currency?: unknown;
  payment_time?: unknown;
  payment_group?: unknown;
};

type ProviderEvent = {
  eventId: string;
  eventType: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  paymentStatus: string;
  amountPaise: number | null;
  currency: string | null;
  eventTime: string | null;
  metadata?: Record<string, unknown>;
};

export async function persistCashfreePaymentEvent(
  admin: SupabaseClient,
  event: ProviderEvent
): Promise<{ ok: boolean; status?: string }> {
  const eventTime = event.eventTime && Number.isFinite(Date.parse(event.eventTime))
    ? new Date(event.eventTime).toISOString()
    : null;
  const { data, error } = await admin.rpc('process_cashfree_payment_event', {
    p_provider_event_id: event.eventId,
    p_event_type: event.eventType,
    p_provider_order_id: event.providerOrderId,
    p_provider_payment_id: event.providerPaymentId,
    p_payment_status: event.paymentStatus,
    p_amount_paise: event.amountPaise,
    p_currency: event.currency,
    p_event_time: eventTime,
    p_metadata: event.metadata || {},
  });
  if (error) {
    console.error('Cashfree event persistence failed:', error.code || 'database_error');
    return { ok: false };
  }
  const result = data && typeof data === 'object' && 'status' in data
    ? String((data as { status: unknown }).status)
    : 'unknown';
  return { ok: true, status: result };
}

export async function verifyCashfreePaymentAndPersist(
  admin: SupabaseClient,
  args: {
    eventId: string;
    eventType: string;
    providerOrderId: string;
    providerPaymentId: string;
    expectedWebhookAmountPaise?: number | null;
    expectedWebhookCurrency?: string | null;
    eventTime?: string | null;
    source: 'webhook' | 'return_status_check';
  }
): Promise<{ ok: boolean; status: 'verified' | 'pending' | 'needs_review' | 'failed' }> {
  const config = getCashfreeConfig();
  if (!config) return { ok: false, status: 'failed' };
  let providerResponse;
  try {
    providerResponse = await cashfreeRequest<unknown>(
      config,
      `/orders/${encodeURIComponent(args.providerOrderId)}/payments`
    );
  } catch {
    return { ok: false, status: 'failed' };
  }
  if (!providerResponse.ok || !Array.isArray(providerResponse.data)) return { ok: false, status: 'failed' };

  const payments = providerResponse.data as ProviderPayment[];
  const payment = payments.find((item) => String(item.cf_payment_id || '') === args.providerPaymentId);
  if (!payment || payment.order_id !== args.providerOrderId) return { ok: false, status: 'failed' };

  if (payment.payment_status === 'FAILED' || payment.payment_status === 'USER_DROPPED') {
    const failedEventType = payment.payment_status === 'FAILED'
      ? 'PAYMENT_FAILED_WEBHOOK'
      : 'PAYMENT_USER_DROPPED_WEBHOOK';
    const recorded = await persistCashfreePaymentEvent(admin, {
      eventId: args.eventId,
      eventType: failedEventType,
      providerOrderId: args.providerOrderId,
      providerPaymentId: args.providerPaymentId,
      paymentStatus: String(payment.payment_status),
      amountPaise: rupeesToPaise(payment.payment_amount),
      currency: typeof payment.payment_currency === 'string' ? payment.payment_currency : null,
      eventTime: args.eventTime || (typeof payment.payment_time === 'string' ? payment.payment_time : null),
      metadata: { verification_source: 'cashfree_api_status_check' },
    });
    return recorded.ok ? { ok: true, status: 'failed' } : { ok: false, status: 'failed' };
  }
  if (payment.payment_status !== 'SUCCESS') return { ok: true, status: 'pending' };

  const amountPaise = rupeesToPaise(payment.payment_amount);
  const webhookValuesMatch = args.source !== 'webhook' || (
    args.expectedWebhookAmountPaise === amountPaise &&
    args.expectedWebhookCurrency === payment.payment_currency
  );
  const event = await persistCashfreePaymentEvent(admin, {
    eventId: args.eventId,
    eventType: args.eventType,
    providerOrderId: args.providerOrderId,
    providerPaymentId: args.providerPaymentId,
    paymentStatus: 'SUCCESS',
    amountPaise: webhookValuesMatch ? amountPaise : args.expectedWebhookAmountPaise ?? null,
    currency: webhookValuesMatch ? String(payment.payment_currency || '') : args.expectedWebhookCurrency ?? null,
    eventTime: args.eventTime || (typeof payment.payment_time === 'string' ? payment.payment_time : null),
    metadata: {
      verification_source: args.source === 'webhook' ? 'signed_webhook_and_cashfree_api' : 'cashfree_api_status_check',
      payment_group: typeof payment.payment_group === 'string' ? payment.payment_group : null,
    },
  });
  if (!event.ok) return { ok: false, status: 'failed' };
  if (event.status === 'verified' || event.status === 'already_verified') {
    return { ok: true, status: 'verified' };
  }
  if (event.status === 'needs_review' || event.status === 'duplicate') return { ok: true, status: 'needs_review' };
  return { ok: false, status: 'failed' };
}
