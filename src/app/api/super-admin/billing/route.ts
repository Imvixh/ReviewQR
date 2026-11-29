import { NextResponse } from 'next/server';
import { getSuperAdminAuthContext } from '@/lib/auth/super-admin';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/env';

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await getSuperAdminAuthContext();
  if (!auth.ok) {
    const status = auth.reason === 'UNAUTHENTICATED' ? 401
      : auth.reason === 'MFA_UNAVAILABLE' ? 503
        : auth.reason === 'UNCONFIGURED' ? 503 : 403;
    return NextResponse.json({ code: auth.reason, error: 'Verified Super Admin access is required.' }, { status });
  }
  if (!isSupabaseConfigured) return NextResponse.json({ code: 'SUPABASE_NOT_CONFIGURED' }, { status: 503 });

  const raw = new URL(request.url).searchParams.get('email')?.trim() || '';
  if (raw.length < 3 || raw.length > 254 || /[\r\n]/.test(raw)) {
    return NextResponse.json({ code: 'INVALID_SEARCH', error: 'Enter at least three characters of an email address.' }, { status: 400 });
  }
  const emailPattern = raw.replace(/[\\%_]/g, '\\$&');

  try {
    const admin = createAdminClient();
    const { data: profiles, error: profilesError } = await admin
      .from('profiles').select('id, email, full_name').ilike('email', `%${emailPattern}%`).limit(25);
    if (profilesError) throw profilesError;
    const users = profiles || [];
    if (!users.length) return NextResponse.json({ ok: true, users: [] }, { headers: { 'Cache-Control': 'private, no-store' } });

    const ids = users.map((user) => user.id);
    const [ordersResult, subscriptionsResult] = await Promise.all([
      admin.from('payment_orders')
        .select('id, user_id, plan_key, amount_paise, discount_paise, coupon_code_hash, currency, provider, provider_order_id, provider_payment_id, status, created_at, expires_at, verified_at, updated_at')
        .in('user_id', ids).order('created_at', { ascending: false }).limit(250),
      admin.from('subscriptions')
        .select('id, user_id, plan_key, status, period_start, period_end, provider, provider_subscription_id, payment_order_id, created_at, updated_at')
        .in('user_id', ids).order('created_at', { ascending: false }).limit(250),
    ]);
    if (ordersResult.error || subscriptionsResult.error) throw ordersResult.error || subscriptionsResult.error;

    const orders = ordersResult.data || [];
    const orderIds = orders.map((order) => order.id);
    const { data: events, error: eventsError } = orderIds.length
      ? await admin.from('payment_events')
        .select('id, payment_order_id, event_type, verification_status, processing_status, received_at, processed_at')
        .in('payment_order_id', orderIds).order('received_at', { ascending: false }).limit(500)
      : { data: [], error: null };
    if (eventsError) throw eventsError;

    const result = users.map((user) => {
      const userOrders = orders.filter((order) => order.user_id === user.id);
      return {
        id: user.id,
        email: user.email || '',
        name: user.full_name || 'User',
        subscriptions: (subscriptionsResult.data || []).filter((subscription) => subscription.user_id === user.id),
        payments: userOrders.map((order) => ({
          ...order,
          events: (events || []).filter((event) => event.payment_order_id === order.id),
        })),
      };
    });
    return NextResponse.json({ ok: true, users: result }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (cause) {
    console.error('Super Admin billing search failed:', cause instanceof Error ? cause.message : 'database_error');
    return NextResponse.json({ code: 'BILLING_SEARCH_UNAVAILABLE' }, { status: 503 });
  }
}
