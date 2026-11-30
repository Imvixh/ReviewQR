import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/env';
import { SUBSCRIPTION_PLANS, isSubscriptionPlanKey } from '@/lib/subscriptions/plans';
import { cashfreeRequest, getCashfreeConfig, getCashfreeConfigMissing, getCashfreeMode } from '@/lib/payments/cashfree';
import { ADMIN_TEST_COUPON_AMOUNT_PAISE, validateAdminTestCouponCode } from '@/lib/payments/admin-test-coupon';
import { getSuperAdminAuthContext } from '@/lib/auth/super-admin';

export const runtime = 'nodejs';

type ReservedOrder = {
  id: string;
  user_id: string;
  plan_key: string;
  amount_paise: number;
  currency: string;
  provider_order_id: string;
  status: string;
  payment_session_id: string | null;
  coupon_code_hash?: string | null;
  discount_paise?: number;
  idempotency_key: string;
  expires_at: string | null;
};

type CashfreeOrder = {
  payment_session_id?: unknown;
  order_id?: unknown;
  order_amount?: unknown;
  order_currency?: unknown;
  order_expiry_time?: unknown;
};

const error = (code: string, status: number) => NextResponse.json({ code }, { status });

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await getAuthenticatedClient(request.headers.get('x-supabase-authorization'));
  if (!auth.ok) return auth.response;
  if (!isSupabaseConfigured) return error('SUPABASE_NOT_CONFIGURED', 503);
  const idempotencyKey = request.headers.get('idempotency-key') || '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return error('INVALID_IDEMPOTENCY_KEY', 400);
  }

  let body: unknown;
  try {
    const rawBody = await request.text();
    if (rawBody.length > 4_096) return error('REQUEST_TOO_LARGE', 413);
    body = JSON.parse(rawBody);
  } catch {
    return error('INVALID_JSON', 400);
  }
  if (!body || typeof body !== 'object') return error('VALIDATION_ERROR', 400);
  const planKey = 'planKey' in body ? body.planKey : undefined;
  const rawPhone = 'phone' in body && typeof body.phone === 'string' ? body.phone.replace(/\D/g, '') : '';
  const couponCode = 'couponCode' in body && typeof body.couponCode === 'string' ? body.couponCode.trim() : '';
  const phone = rawPhone.length === 12 && rawPhone.startsWith('91') ? rawPhone.slice(2) : rawPhone;
  if (!isSubscriptionPlanKey(planKey) || !/^\d{10}$/.test(phone)) {
    return error('VALIDATION_ERROR', 400);
  }
  if (!auth.user.email || auth.user.email.length > 254) return error('ACCOUNT_EMAIL_REQUIRED', 400);

  let couponCodeHash: string | null = null;
  if (couponCode) {
    // The ₹1 Super Admin test coupon is a sandbox-only tool; never honour it
    // against production Cashfree credentials.
    if (getCashfreeMode() !== 'sandbox') return error('ADMIN_TEST_COUPON_UNAVAILABLE', 403);
    const superAdmin = await getSuperAdminAuthContext();
    if (!superAdmin.ok || superAdmin.user.id !== auth.user.id) return error('ADMIN_TEST_COUPON_UNAVAILABLE', 403);
    const coupon = validateAdminTestCouponCode(couponCode);
    if (!coupon.configured) return error('ADMIN_TEST_COUPON_NOT_CONFIGURED', 503);
    if (!coupon.valid || !coupon.codeHash) return error('INVALID_COUPON', 400);
    couponCodeHash = coupon.codeHash;
  }

  const config = getCashfreeConfig();
  if (!config) return NextResponse.json({ code: 'CASHFREE_SANDBOX_NOT_CONFIGURED', missing: getCashfreeConfigMissing() }, { status: 503 });

  const regularAmountPaise = SUBSCRIPTION_PLANS[planKey].pricePaise;
  const amountPaise = couponCodeHash ? ADMIN_TEST_COUPON_AMOUNT_PAISE : regularAmountPaise;
  const providerOrderId = `rev_${randomUUID().replaceAll('-', '')}`;
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return error('PAYMENT_STORAGE_UNAVAILABLE', 503);
  }

  if (couponCodeHash) {
    const { data: redeemed, error: redemptionLookupError } = await admin
      .from('payment_orders')
      .select('id')
      .eq('coupon_code_hash', couponCodeHash)
      .eq('status', 'verified')
      .maybeSingle();
    if (redemptionLookupError) return error('COUPON_STORAGE_UNAVAILABLE', 503);
    if (redeemed) return error('COUPON_ALREADY_REDEEMED', 409);
  }

  const { data: reservedData, error: reserveError } = await admin.rpc('reserve_cashfree_payment_order', {
    p_user_id: auth.user.id,
    p_plan_key: planKey,
    p_idempotency_key: idempotencyKey,
    p_provider_order_id: providerOrderId,
    p_amount_paise: amountPaise,
    p_coupon_code_hash: couponCodeHash,
  });
  if (reserveError) {
    if (reserveError.message?.includes('ACTIVE_SUBSCRIPTION_EXISTS')) return error('ACTIVE_SUBSCRIPTION_EXISTS', 409);
    console.error('Could not reserve Cashfree order:', reserveError.code || 'database_error');
    return error('PAYMENT_STORAGE_UNAVAILABLE', 503);
  }

  const order = (Array.isArray(reservedData) ? reservedData[0] : reservedData) as ReservedOrder | null;
  if (!order || order.user_id !== auth.user.id) return error('PAYMENT_ORDER_UNAVAILABLE', 503);
  if (order.plan_key !== planKey) return error('CHECKOUT_ALREADY_IN_PROGRESS', 409);
  if (Number(order.amount_paise) !== amountPaise || (order.coupon_code_hash || null) !== couponCodeHash) {
    return error('CHECKOUT_ALREADY_IN_PROGRESS', 409);
  }
  if (order.status !== 'pending') return error('ORDER_NOT_PAYABLE', 409);
  if (order.expires_at && Date.parse(order.expires_at) <= Date.now()) {
    await admin.from('payment_orders')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', order.id)
      .eq('user_id', auth.user.id)
      .eq('status', 'pending');
    return error('ORDER_EXPIRED', 409);
  }
  if (order.payment_session_id) {
    return NextResponse.json({
      ok: true,
      orderId: order.provider_order_id,
      paymentSessionId: order.payment_session_id,
      amountPaise: order.amount_paise,
      discountPaise: order.discount_paise || 0,
      couponApplied: Boolean(order.coupon_code_hash),
      planKey: order.plan_key,
      mode: config.mode,
    });
  }

  const returnUrl = `${config.appOrigin}/subscription/return?order_id={order_id}`;
  const notifyUrl = `${config.appOrigin}/api/payments/cashfree/webhook`;
  const createPayload = {
    order_id: order.provider_order_id,
    order_amount: order.amount_paise / 100,
    order_currency: order.currency,
    customer_details: {
      customer_id: `user_${auth.user.id.replaceAll('-', '')}`,
      customer_email: auth.user.email,
      customer_phone: phone,
    },
    order_meta: { return_url: returnUrl, notify_url: notifyUrl },
    order_expiry_time: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    order_note: `ReviewQR ${order.plan_key} manual renewal`,
  };

  let providerResult: { ok: boolean; status: number; data: CashfreeOrder | null };
  try {
    providerResult = await cashfreeRequest<CashfreeOrder>(config, '/orders', {
      method: 'POST',
      headers: { 'x-idempotency-key': order.idempotency_key },
      body: JSON.stringify(createPayload),
    });
    if (!providerResult.ok) {
      // If a retry reached Cashfree after its first response was lost, recover
      // the existing session instead of creating another chargeable order.
      providerResult = await cashfreeRequest<CashfreeOrder>(
        config,
        `/orders/${encodeURIComponent(order.provider_order_id)}`
      );
    }
  } catch {
    console.error('Cashfree order request failed.');
    return error('CASHFREE_ORDER_UNAVAILABLE', 502);
  }

  const providerOrder = providerResult.data;
  if (
    !providerResult.ok || !providerOrder ||
    providerOrder.order_id !== order.provider_order_id ||
    providerOrder.order_currency !== order.currency ||
    typeof providerOrder.order_amount !== 'number' ||
    Math.round(providerOrder.order_amount * 100) !== order.amount_paise ||
    typeof providerOrder.payment_session_id !== 'string' ||
    providerOrder.payment_session_id.length < 8 || providerOrder.payment_session_id.length > 2048
  ) {
    console.error('Cashfree returned an invalid or mismatched order response:', providerResult.status);
    return error('CASHFREE_ORDER_UNAVAILABLE', 502);
  }

  const providerExpiry = typeof providerOrder.order_expiry_time === 'string' && Number.isFinite(Date.parse(providerOrder.order_expiry_time))
    ? providerOrder.order_expiry_time
    : createPayload.order_expiry_time;
  const { data: saved, error: saveError } = await admin
    .from('payment_orders')
    .update({ payment_session_id: providerOrder.payment_session_id, expires_at: providerExpiry, updated_at: new Date().toISOString() })
    .eq('id', order.id)
    .eq('user_id', auth.user.id)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (saveError || !saved) {
    console.error('Cashfree session persistence failed:', saveError?.code || 'order_state_changed');
    return error('PAYMENT_STORAGE_UNAVAILABLE', 503);
  }

  return NextResponse.json({
    ok: true,
    orderId: order.provider_order_id,
    paymentSessionId: providerOrder.payment_session_id,
    amountPaise: order.amount_paise,
    discountPaise: order.discount_paise || 0,
    couponApplied: Boolean(order.coupon_code_hash),
    planKey: order.plan_key,
    mode: config.mode,
  });
}
