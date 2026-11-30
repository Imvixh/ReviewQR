import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { createAdminClient } from '@/lib/supabase/admin';
import { BILLING_PLANS } from '@/lib/billing/plans';
import {
  createCashfreeOrder,
  generateOrderId,
  getCashfreeEnv,
  isCashfreeConfigured,
} from '@/lib/billing/cashfree';
import { createPendingSubscription } from '@/lib/billing/subscription';

export const runtime = 'nodejs';

const checkoutSchema = z.object({
  plan: z.enum(['monthly', 'yearly']),
});

/**
 * Starts a Cashfree subscription purchase: generates our order id, records a
 * 'created' subscription row, then creates the Cashfree order and returns its
 * payment_session_id for the Cashfree checkout JS. The subscription is
 * activated only after a verified payment (verify route or webhook) — never
 * by this route alone. Renewals are manual: each purchase is a fresh order
 * for one period (Cashfree auto-debit Subscriptions are a future follow-up).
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
  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ code: 'INVALID_PLAN' }, { status: 400 });
  }

  const plan = BILLING_PLANS[parsed.data.plan];
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin;
  const orderId = generateOrderId(auth.user.id);

  try {
    const admin = createAdminClient();
    const subscription = await createPendingSubscription(
      admin,
      auth.user.id,
      plan.id,
      orderId
    );

    const order = await createCashfreeOrder({
      orderId,
      amountInr: plan.amountInr,
      customer: {
        id: auth.user.id,
        email: auth.user.email,
        phone: auth.user.phone || null,
        name:
          (auth.user.user_metadata?.full_name as string | undefined) ||
          (auth.user.user_metadata?.name as string | undefined) ||
          null,
      },
      returnUrl: `${appUrl}/?billing=return&order_id={order_id}`,
      notifyUrl: `${appUrl}/api/billing/webhook`,
      note: `Revily ${plan.label} subscription`,
    });

    if (!order.payment_session_id) {
      return NextResponse.json({ code: 'CHECKOUT_FAILED' }, { status: 503 });
    }

    return NextResponse.json({
      ok: true,
      orderId,
      paymentSessionId: order.payment_session_id,
      mode: getCashfreeEnv(),
      amount: plan.amountInr,
      currency: 'INR',
      plan: plan.id,
      subscriptionId: subscription.id,
    });
  } catch (error) {
    console.error('Failed to create Cashfree checkout order:', error);
    return NextResponse.json({ code: 'CHECKOUT_FAILED' }, { status: 503 });
  }
}
