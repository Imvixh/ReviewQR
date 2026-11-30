import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSubscriptionActive } from '@/lib/billing/plans';
import { getLatestSubscription } from '@/lib/billing/subscription';

export const runtime = 'nodejs';

/**
 * Returns the caller's current subscription state for the pricing UI and for
 * paid-download gating in QR Studio. `active` is true only while a paid
 * period is still running.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await getAuthenticatedClient();
  if (!auth.ok) return auth.response;

  try {
    const admin = createAdminClient();
    const subscription = await getLatestSubscription(admin, auth.user.id);
    if (!subscription) {
      return NextResponse.json({ active: false, status: 'none', plan: null });
    }
    return NextResponse.json({
      active: isSubscriptionActive(subscription),
      status: subscription.status,
      plan: subscription.plan,
      currentPeriodEnd: subscription.current_period_end,
    });
  } catch (error) {
    console.error('Failed to load subscription status:', error);
    return NextResponse.json({ code: 'SUBSCRIPTION_READ_FAILED' }, { status: 503 });
  }
}
