import { redirect } from 'next/navigation';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import SubscriptionBilling from './subscription-billing';

export const dynamic = 'force-dynamic';

export default async function SubscriptionPage() {
  const auth = await getAuthenticatedClient();
  if (!auth.ok) redirect('/qr-studio');
  return <SubscriptionBilling />;
}
