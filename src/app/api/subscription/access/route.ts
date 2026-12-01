import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { resolveSubscriptionEntitlement } from '@/lib/subscriptions/entitlements';

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await getAuthenticatedClient(request.headers.get('x-supabase-authorization'));
  if (!auth.ok) return auth.response;
  const entitlement = await resolveSubscriptionEntitlement(auth.supabase, auth.user.id);
  if (entitlement.status === 'unavailable') {
    return NextResponse.json({ code: 'ENTITLEMENT_UNAVAILABLE' }, { status: 503 });
  }
  if (entitlement.status !== 'active') {
    return NextResponse.json({ code: 'SUBSCRIPTION_REQUIRED' }, { status: 403 });
  }
  return NextResponse.json({
    ok: true,
    plan: entitlement.plan,
    periodEnd: entitlement.periodEnd,
    qrCreationLimit: entitlement.qrCreationLimit,
    qrCreationsUsed: entitlement.qrCreationsUsed,
    qrCreationsRemaining: entitlement.qrCreationsRemaining,
  });
}
