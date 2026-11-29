'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { createClient as createSupabaseBrowserClient } from '@/lib/supabase/client';

type PaymentResult = {
  status: 'verified' | 'pending' | 'failed' | 'cancelled' | 'needs_review' | 'refunded' | string;
  planKey?: 'monthly' | 'annual';
  amountPaise?: number;
};

export default function SubscriptionReturnPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center bg-[#F8F9FF] text-slate-600">Checking payment…</main>}>
      <SubscriptionReturnContent />
    </Suspense>
  );
}

function SubscriptionReturnContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const orderId = searchParams.get('order_id') || '';
  const [result, setResult] = useState<PaymentResult | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const checkStatus = useCallback(async () => {
    if (!orderId) {
      setError('Cashfree did not return an order reference.');
      return;
    }
    setChecking(true);
    setError('');
    try {
      const { data: sessionData, error: sessionError } = await createSupabaseBrowserClient().auth.getSession();
      const accessToken = !sessionError ? sessionData.session?.access_token : null;
      const response = await fetch(`/api/subscription/orders/${encodeURIComponent(orderId)}`, {
        cache: 'no-store',
        headers: accessToken ? { 'X-Supabase-Authorization': `Bearer ${accessToken}` } : {},
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        if (payload.code === 'UNAUTHENTICATED') {
          setError('Sign in to verify this payment. Your QR design is saved in this browser session.');
        } else if (payload.code === 'ORDER_NOT_FOUND') {
          setError('This payment order could not be found for your account.');
        } else {
          setError('The payment status could not be checked yet. Please try again shortly.');
        }
        return;
      }
      setResult(payload as PaymentResult);
      if (payload.status !== 'pending' && (payload.planKey === 'monthly' || payload.planKey === 'annual')) {
        sessionStorage.removeItem(`reviewqr.cashfree.idempotency.${payload.planKey}`);
      }
    } catch {
      setError('The payment status could not be checked yet. Please try again shortly.');
    } finally {
      setChecking(false);
    }
  }, [orderId]);

  useEffect(() => { void checkStatus(); }, [checkStatus]);

  const status = result?.status;
  const isVerified = status === 'verified';
  const isTerminal = status === 'failed' || status === 'cancelled' || status === 'needs_review' || status === 'refunded';

  return (
    <main className="grid min-h-screen place-items-center bg-[#F8F9FF] p-5">
      <section className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-8 shadow-xl">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700">REVVLY · Cashfree sandbox</p>
        <h1 className="mt-3 text-2xl font-extrabold text-slate-950">
          {checking && !result ? 'Verifying payment' : isVerified ? 'Payment verified' : status === 'pending' ? 'Payment pending' : isTerminal ? 'Payment needs attention' : 'Check payment status'}
        </h1>
        <p className="mt-3 leading-7 text-slate-600">
          {isVerified
            ? `Your ${result?.planKey === 'annual' ? 'annual' : 'monthly'} plan is active. Return to your QR design to download.`
            : status === 'pending'
              ? 'Cashfree has not confirmed a successful payment yet. The status can take a little time to update.'
              : status === 'failed' || status === 'cancelled'
                ? 'No subscription was activated. You can return to your QR design and try checkout again.'
                : status === 'needs_review' || status === 'refunded'
                  ? 'This payment needs a support review. Access was not granted from the browser return alone.'
                  : 'We will verify the payment directly with Cashfree before changing your account access.'}
        </p>
        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {status && <p className="mt-4 text-xs text-slate-500">Verified status: {status.replaceAll('_', ' ')}</p>}
        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          {(isVerified || isTerminal) && (
            <button type="button" onClick={() => router.push('/qr-studio?resumeDownload=1')} className="flex-1 rounded-xl bg-blue-700 px-4 py-3 font-bold text-white">
              Return to QR design
            </button>
          )}
          {!isVerified && (
            <button type="button" disabled={checking} onClick={() => void checkStatus()} className="flex-1 rounded-xl border border-slate-300 px-4 py-3 font-bold text-slate-800 disabled:opacity-60">
              {checking ? 'Checking…' : status === 'pending' ? 'Check again' : 'Verify payment'}
            </button>
          )}
        </div>
      </section>
    </main>
  );
}
