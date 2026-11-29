import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { SUBSCRIPTION_PLANS, type SubscriptionPlanKey } from './plans';

export type SubscriptionEntitlement =
  | {
      status: 'inactive';
      plan: null;
      periodStart: null;
      periodEnd: null;
      qrCreationLimit: 0;
      qrCreationsUsed: 0;
      qrCreationsRemaining: 0;
    }
  | {
      status: 'unavailable';
      plan: null;
      periodStart: null;
      periodEnd: null;
      qrCreationLimit: 0;
      qrCreationsUsed: 0;
      qrCreationsRemaining: 0;
    }
  | {
      status: 'active';
      plan: SubscriptionPlanKey;
      periodStart: string;
      periodEnd: string;
      qrCreationLimit: number;
      qrCreationsUsed: number;
      qrCreationsRemaining: number;
    };

const emptyEntitlement = (status: 'inactive' | 'unavailable'): SubscriptionEntitlement => ({
  status,
  plan: null,
  periodStart: null,
  periodEnd: null,
  qrCreationLimit: 0,
  qrCreationsUsed: 0,
  qrCreationsRemaining: 0,
});

export async function resolveSubscriptionEntitlement(
  supabase: SupabaseClient,
  userId: string,
  now = new Date()
): Promise<SubscriptionEntitlement> {
  const nowIso = now.toISOString();
  const { data: subscription, error: subscriptionError } = await supabase
    .from('subscriptions')
    .select('id, plan_key, period_start, period_end')
    .eq('user_id', userId)
    .eq('status', 'active')
    .lte('period_start', nowIso)
    .gt('period_end', nowIso)
    .order('period_start', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (subscriptionError) return emptyEntitlement('unavailable');
  if (!subscription) return emptyEntitlement('inactive');

  const planKey: SubscriptionPlanKey | null =
    subscription.plan_key === 'monthly' || subscription.plan_key === 'annual'
      ? subscription.plan_key
      : null;
  if (!planKey) {
    return emptyEntitlement('unavailable');
  }

  const { count, error: qrCountError } = await supabase
    .from('qr_codes')
    .select('id', { count: 'exact', head: true })
    .eq('owner_id', userId)
    .gte('created_at', subscription.period_start)
    .lt('created_at', subscription.period_end);

  if (qrCountError || count === null) return emptyEntitlement('unavailable');

  const limit = SUBSCRIPTION_PLANS[planKey].qrCreationLimit;
  const used = Math.max(0, count);
  return {
    status: 'active',
    plan: planKey,
    periodStart: subscription.period_start,
    periodEnd: subscription.period_end,
    qrCreationLimit: limit,
    qrCreationsUsed: used,
    qrCreationsRemaining: Math.max(0, limit - used),
  };
}
