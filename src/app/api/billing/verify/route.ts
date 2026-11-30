import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  fetchCashfreeOrder,
  fetchSuccessfulPaymentId,
  isCashfreeConfigured,
} from '@/lib/billing/cashfree';
import { activateSubscriptionByOrderId } from '@/lib/billing/subscription';

export const runtime = 'nodejs';

const verifySchema = z.object({
  order_id: z.string().min(3).max(100),
});

/**
 * Verifies a completed Cashfree checkout server-side: fetches the order from
 * Cashfree and activates the caller's subscription ONLY when Cashfree reports
 * order_status 'PAID'. Nothing the browser sends is trusted on its own. The
 * webhook route performs the same activation server-to-server as a fallback.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const auth = await getAuthenticatedClient();
  if (!auth.ok) return auth.response;

  if (!isCashfreeConfigured()) {
    return NextResponse.json({ code: 'CASHFREE_NOT_CONFIGURED' }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_BODY' }, { status: 400 });
  }
  const parsed = verifySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ code: 'INVALID_PAYMENT' }, { status: 400 });
  }

  const orderId = parsed.data.order_id;

  try {
    const order = await fetchCashfreeOrder(orderId);
    if (order.order_status !== 'PAID') {
      return NextResponse.json(
        { code: 'PAYMENT_NOT_COMPLETED', orderStatus: order.order_status },
        { status: 402 }
      );
    }

    const paymentId =
      (await fetchSuccessfulPaymentId(orderId)) ||
      (order.cf_order_id != null ? String(order.cf_order_id) : orderId);

    const admin = createAdminClient();
    const subscription = await activateSubscriptionByOrderId(admin, orderId, paymentId);
    if (!subscription || subscription.user_id !== auth.user.id) {
      return NextResponse.json({ code: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      status: subscription.status,
      plan: subscription.plan,
      currentPeriodEnd: subscription.current_period_end,
    });
  } catch (error) {
    console.error('Failed to verify Cashfree payment:', error);
    return NextResponse.json({ code: 'ACTIVATION_FAILED' }, { status: 503 });
  }
}
