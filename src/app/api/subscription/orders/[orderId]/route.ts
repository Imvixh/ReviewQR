import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/env';
import { cashfreeRequest, getCashfreeConfig, rupeesToPaise } from '@/lib/payments/cashfree';
import { verifyCashfreePaymentAndPersist } from '@/lib/payments/process-cashfree';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ orderId: string }> };
type CashfreePayment = {
  cf_payment_id?: unknown;
  order_id?: unknown;
  payment_status?: unknown;
  payment_amount?: unknown;
  payment_currency?: unknown;
  payment_time?: unknown;
};

export async function GET(request: Request, { params }: RouteContext): Promise<NextResponse> {
  const auth = await getAuthenticatedClient(request.headers.get('x-supabase-authorization'));
  if (!auth.ok) return auth.response;
  const config = getCashfreeConfig();
  if (!config || !isSupabaseConfigured) {
    return NextResponse.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 503 });
  }

  const { orderId } = await params;
  if (!/^rev_[a-f0-9]{32}$/.test(orderId)) {
    return NextResponse.json({ code: 'ORDER_NOT_FOUND' }, { status: 404 });
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 503 });
  }
  const { data: order, error } = await admin
    .from('payment_orders')
    .select('id, user_id, plan_key, amount_paise, currency, provider_order_id, status, expires_at')
    .eq('provider', 'cashfree')
    .eq('provider_order_id', orderId)
    .eq('user_id', auth.user.id)
    .maybeSingle();
  if (error) return NextResponse.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 503 });
  if (!order) return NextResponse.json({ code: 'ORDER_NOT_FOUND' }, { status: 404 });

  if (order.status === 'pending' && order.expires_at && Date.parse(order.expires_at) <= Date.now()) {
    const { data: expired } = await admin
      .from('payment_orders')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', order.id)
      .eq('user_id', auth.user.id)
      .eq('status', 'pending')
      .select('status')
      .maybeSingle();
    return NextResponse.json({ ok: true, status: expired?.status || 'cancelled', planKey: order.plan_key });
  }

  if (order.status !== 'pending') {
    return NextResponse.json({
      ok: true,
      status: order.status,
      planKey: order.plan_key,
      amountPaise: order.amount_paise,
    });
  }

  let providerPayments;
  try {
    providerPayments = await cashfreeRequest<unknown>(config, `/orders/${encodeURIComponent(orderId)}/payments`);
  } catch {
    return NextResponse.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 502 });
  }
  if (!providerPayments.ok || !Array.isArray(providerPayments.data)) {
    return NextResponse.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 502 });
  }

  const payments = (providerPayments.data as CashfreePayment[])
    .filter((payment) => payment.order_id === orderId)
    .sort((a, b) => Date.parse(String(a.payment_time || '')) - Date.parse(String(b.payment_time || '')));
  const successful = payments.filter((payment) => payment.payment_status === 'SUCCESS');
  if (successful.length > 1) {
    for (const payment of successful) {
      if (payment.cf_payment_id === undefined || payment.cf_payment_id === null) continue;
      await verifyCashfreePaymentAndPersist(admin, {
        eventId: `return_${String(payment.cf_payment_id)}`,
        eventType: 'PAYMENT_SUCCESS_WEBHOOK',
        providerOrderId: orderId,
        providerPaymentId: String(payment.cf_payment_id),
        expectedWebhookAmountPaise: rupeesToPaise(payment.payment_amount),
        expectedWebhookCurrency: typeof payment.payment_currency === 'string' ? payment.payment_currency : null,
        eventTime: typeof payment.payment_time === 'string' ? payment.payment_time : null,
        source: 'return_status_check',
      });
    }
    return NextResponse.json({ ok: true, status: 'needs_review', planKey: order.plan_key });
  }

  const relevantPayment = successful[0] || [...payments].reverse().find((payment) =>
    payment.payment_status === 'FAILED' || payment.payment_status === 'USER_DROPPED'
  );
  if (!relevantPayment || relevantPayment.cf_payment_id === undefined || relevantPayment.cf_payment_id === null) {
    return NextResponse.json({ ok: true, status: 'pending', planKey: order.plan_key });
  }

  const result = await verifyCashfreePaymentAndPersist(admin, {
    eventId: `return_${String(relevantPayment.cf_payment_id)}`,
    eventType: relevantPayment.payment_status === 'SUCCESS' ? 'PAYMENT_SUCCESS_WEBHOOK' : 'PAYMENT_STATUS_CHECK',
    providerOrderId: orderId,
    providerPaymentId: String(relevantPayment.cf_payment_id),
    expectedWebhookAmountPaise: rupeesToPaise(relevantPayment.payment_amount),
    expectedWebhookCurrency: typeof relevantPayment.payment_currency === 'string' ? relevantPayment.payment_currency : null,
    eventTime: typeof relevantPayment.payment_time === 'string' ? relevantPayment.payment_time : null,
    source: 'return_status_check',
  });
  if (!result.ok) return NextResponse.json({ code: 'PAYMENT_STATUS_UNAVAILABLE' }, { status: 502 });

  const { data: updated } = await admin
    .from('payment_orders')
    .select('status, plan_key, amount_paise')
    .eq('id', order.id)
    .maybeSingle();
  return NextResponse.json({
    ok: true,
    status: updated?.status || result.status,
    planKey: updated?.plan_key || order.plan_key,
    amountPaise: updated?.amount_paise || order.amount_paise,
  });
}
