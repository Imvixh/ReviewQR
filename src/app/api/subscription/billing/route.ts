import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { resolveSubscriptionEntitlement } from '@/lib/subscriptions/entitlements';

export async function GET(): Promise<NextResponse> {
  const auth = await getAuthenticatedClient();
  if (!auth.ok) return auth.response;

  const [entitlement, subscriptions, payments] = await Promise.all([
    resolveSubscriptionEntitlement(auth.supabase, auth.user.id),
    auth.supabase.from('subscriptions')
      .select('id, plan_key, status, period_start, period_end, provider, payment_order_id, created_at')
      .eq('user_id', auth.user.id).order('created_at', { ascending: false }).limit(50),
    auth.supabase.from('payment_orders')
      .select('id, plan_key, amount_paise, currency, provider, provider_order_id, provider_payment_id, status, created_at, expires_at, verified_at, updated_at')
      .eq('user_id', auth.user.id).order('created_at', { ascending: false }).limit(50),
  ]);

  if (entitlement.status === 'unavailable' || subscriptions.error || payments.error) {
    return NextResponse.json({ code: 'BILLING_UNAVAILABLE' }, { status: 503 });
  }

  return NextResponse.json({
    ok: true,
    entitlement,
    subscriptions: subscriptions.data || [],
    payments: payments.data || [],
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
