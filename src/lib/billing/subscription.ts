import { createAdminClient } from '@/lib/supabase/admin';
import {
  BILLING_PLANS,
  computePeriodEnd,
  isSubscriptionActive,
  type BillingPlanId,
  type SubscriptionStatusRow,
} from './plans';

export interface SubscriptionRecord extends SubscriptionStatusRow {
  id: string;
  user_id: string;
  plan: BillingPlanId;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  current_period_start: string | null;
  created_at: string;
}

const SUBSCRIPTION_FIELDS =
  'id, user_id, plan, status, amount_paise, currency, gateway_order_id, gateway_payment_id, current_period_start, current_period_end, created_at';

type AdminClient = ReturnType<typeof createAdminClient>;

/** Creates the pending ('created') subscription row for a new Cashfree order. */
export async function createPendingSubscription(
  admin: AdminClient,
  userId: string,
  plan: BillingPlanId,
  orderId: string
): Promise<SubscriptionRecord> {
  const { data, error } = await admin
    .from('subscriptions')
    .insert({
      user_id: userId,
      plan,
      status: 'created',
      amount_paise: BILLING_PLANS[plan].amountPaise,
      currency: 'INR',
      gateway_order_id: orderId,
    })
    .select(SUBSCRIPTION_FIELDS)
    .single();
  if (error || !data) {
    throw new Error('SUBSCRIPTION_CREATE_FAILED');
  }
  return data as SubscriptionRecord;
}

/**
 * Activates the subscription for a verified payment. Idempotent: if the row
 * is already active for this payment, it is returned unchanged so duplicate
 * verify/webhook deliveries cannot extend the period twice.
 */
export async function activateSubscriptionByOrderId(
  admin: AdminClient,
  orderId: string,
  paymentId: string
): Promise<SubscriptionRecord | null> {
  const { data: existing, error: readError } = await admin
    .from('subscriptions')
    .select(SUBSCRIPTION_FIELDS)
    .eq('gateway_order_id', orderId)
    .maybeSingle();
  if (readError) throw new Error('SUBSCRIPTION_READ_FAILED');
  if (!existing) return null;

  const row = existing as SubscriptionRecord;
  if (row.status === 'active' && row.gateway_payment_id === paymentId) {
    return row;
  }

  const now = new Date();
  // If a still-active period exists (e.g. an early renewal), extend from its end.
  const start =
    row.status === 'active' && row.current_period_end && new Date(row.current_period_end) > now
      ? new Date(row.current_period_end)
      : now;
  const { data, error } = await admin
    .from('subscriptions')
    .update({
      status: 'active',
      gateway_payment_id: paymentId,
      current_period_start: row.current_period_start ?? now.toISOString(),
      current_period_end: computePeriodEnd(row.plan, start).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
    .select(SUBSCRIPTION_FIELDS)
    .single();
  if (error || !data) throw new Error('SUBSCRIPTION_ACTIVATE_FAILED');
  return data as SubscriptionRecord;
}

export async function markSubscriptionFailedByOrderId(
  admin: AdminClient,
  orderId: string
): Promise<void> {
  await admin
    .from('subscriptions')
    .update({ status: 'failed', updated_at: new Date().toISOString() })
    .eq('gateway_order_id', orderId)
    .eq('status', 'created');
}

/** Latest subscription row for a user (any status), or null. */
export async function getLatestSubscription(
  admin: AdminClient,
  userId: string
): Promise<SubscriptionRecord | null> {
  const { data, error } = await admin
    .from('subscriptions')
    .select(SUBSCRIPTION_FIELDS)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error('SUBSCRIPTION_READ_FAILED');
  return (data as SubscriptionRecord | null) ?? null;
}

/**
 * True only when the user has a subscription whose paid period is still
 * running. Used to gate paid (guided) QR downloads — fails closed on any
 * database error so unpaid downloads are never served by mistake.
 */
export async function hasActivePaidAccess(
  admin: AdminClient,
  userId: string
): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from('subscriptions')
      .select('status, current_period_end')
      .eq('user_id', userId)
      .eq('status', 'active')
      .order('current_period_end', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return false;
    return isSubscriptionActive(data as SubscriptionStatusRow | null);
  } catch {
    return false;
  }
}
