'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type BillingData = {
  entitlement: {
    status: 'active' | 'inactive' | 'unavailable';
    plan: 'monthly' | 'annual' | null;
    periodStart: string | null;
    periodEnd: string | null;
    qrCreationLimit: number;
    qrCreationsUsed: number;
    qrCreationsRemaining: number;
  };
  subscriptions: Array<{ id: string; plan_key: string; status: string; period_start: string; period_end: string; created_at: string }>;
  payments: Array<{ id: string; plan_key: string; amount_paise: number; currency: string; provider_order_id: string | null; provider_payment_id: string | null; status: string; created_at: string; verified_at: string | null }>;
};

type CashfreeCheckout = { checkout: (options: { paymentSessionId: string }) => Promise<{ error?: { message?: string } } | void> };
declare global { interface Window { Cashfree?: (options: { mode: 'sandbox' | 'production' }) => CashfreeCheckout } }

function loadCashfree(): Promise<void> {
  if (window.Cashfree) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.async = true;
    script.onload = () => window.Cashfree ? resolve() : reject(new Error('Cashfree checkout did not initialize.'));
    script.onerror = () => reject(new Error('Cashfree checkout could not be loaded.'));
    document.head.appendChild(script);
  });
}

const date = (value: string | null) => value ? new Date(value).toLocaleString() : '—';
const planName = (key: string) => key === 'annual' ? 'Annual' : 'Monthly';
const statusName = (status: string) => ({
  pending: 'Pending with provider', verified: 'Verified by server', failed: 'Failed',
  cancelled: 'Cancelled / expired', needs_review: 'Needs manual review', refunded: 'Refunded',
  active: 'Active', expired: 'Expired', suspended: 'Suspended',
} as Record<string, string>)[status] || status;

export default function SubscriptionBilling() {
  const [data, setData] = useState<BillingData | null>(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<'monthly' | 'annual' | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/subscription/billing', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.code || 'Billing details are unavailable.');
      setData(result);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Billing details are unavailable.');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const startCheckout = async (planKey: 'monthly' | 'annual') => {
    const normalizedPhone = phone.replace(/\D/g, '');
    if (!/^\d{10}$/.test(normalizedPhone)) { setError('Enter a valid 10-digit mobile number for Cashfree checkout.'); return; }
    setBusy(planKey); setError('');
    try {
      const storageKey = `reviewqr.cashfree.idempotency.${planKey}`;
      let idempotencyKey = sessionStorage.getItem(storageKey);
      if (!idempotencyKey) { idempotencyKey = crypto.randomUUID(); sessionStorage.setItem(storageKey, idempotencyKey); }
      const response = await fetch('/api/subscription/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ planKey, phone: normalizedPhone }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok || !result.paymentSessionId || (result.mode !== 'sandbox' && result.mode !== 'production')) {
        if (result.code === 'ORDER_EXPIRED' || result.code === 'ORDER_NOT_PAYABLE') sessionStorage.removeItem(storageKey);
        throw new Error(result.code === 'CASHFREE_SANDBOX_NOT_CONFIGURED'
          ? `Cashfree credentials and a public HTTPS app URL must be configured before checkout can start.${Array.isArray(result.missing) && result.missing.length ? ` Missing or invalid: ${result.missing.join(', ')}.` : ''}`
          : result.code === 'ACTIVE_SUBSCRIPTION_EXISTS'
            ? 'This account already has an active subscription.'
            : result.code === 'CHECKOUT_ALREADY_IN_PROGRESS'
              ? 'Finish or wait for the current checkout to expire before selecting another plan.'
              : 'Could not start Cashfree checkout. Please try again.');
      }
      await loadCashfree();
      const checkout = window.Cashfree?.({ mode: result.mode });
      if (!checkout) throw new Error('Cashfree checkout did not initialize.');
      const outcome = await checkout.checkout({ paymentSessionId: result.paymentSessionId });
      if (outcome?.error?.message) throw new Error(outcome.error.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start checkout.');
    } finally { setBusy(null); }
  };

  const active = data?.entitlement.status === 'active';
  return (
    <main className="min-h-screen bg-[#F8F9FF] px-4 py-10 text-[#0B1C30]">
      <div className="mx-auto max-w-4xl space-y-6">
        <Link href="/qr-studio" className="text-sm font-semibold text-blue-700">← Back to QR Studio</Link>
        <header><p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-700">Account</p><h1 className="mt-2 text-3xl font-bold">Plan and billing</h1><p className="mt-2 text-slate-600">View your access, QR allowance, and Cashfree payment history.</p></header>
        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>}
        {loading ? <p role="status" className="rounded-2xl bg-white p-6">Loading billing details…</p> : data && <>
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div><p className="text-sm text-slate-500">Current access</p><h2 className="mt-1 text-2xl font-bold">{active ? `${planName(data.entitlement.plan || 'monthly')} plan` : 'No active subscription'}</h2></div>
              <span className={`rounded-full px-3 py-1 text-xs font-bold ${active ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{active ? 'Active' : data.entitlement.status === 'unavailable' ? 'Status unavailable' : 'Expired or not purchased'}</span>
            </div>
            {active && <div className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
              <div><p className="text-slate-500">Period started</p><p className="mt-1 font-semibold">{date(data.entitlement.periodStart)}</p></div>
              <div><p className="text-slate-500">Period ends</p><p className="mt-1 font-semibold">{date(data.entitlement.periodEnd)}</p></div>
              <div><p className="text-slate-500">QR creations remaining</p><p className="mt-1 font-semibold">{data.entitlement.qrCreationsRemaining} of {data.entitlement.qrCreationLimit} ({data.entitlement.qrCreationsUsed} used)</p></div>
            </div>}
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold">{active ? 'Renewal' : 'Choose a plan'}</h2>
            <p className="mt-1 text-sm text-slate-600">Payments are manual. A new checkout is available after the current plan expires; no automatic charges are enabled.</p>
            <label className="mt-4 block text-sm font-semibold">Mobile number for Cashfree
              <input type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={16} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="10-digit mobile number" className="mt-1 block w-full max-w-sm rounded-xl border border-slate-300 px-3 py-2.5 font-normal" />
            </label>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <button disabled={active || Boolean(busy)} onClick={() => void startCheckout('monthly')} className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-left font-semibold text-blue-950 disabled:cursor-not-allowed disabled:opacity-50"><span className="block text-xl">₹99 / month</span><span className="mt-1 block text-xs font-normal">1 new QR code included · Valid for 1 month</span><span className="mt-2 block text-xs font-normal">✓ Guided Review Assistant QR</span><span className="block text-xs font-normal">✓ Print-ready posters (PNG + Print/PDF)</span><span className="block text-xs font-normal">✓ All templates &amp; custom branding</span></button>
              <button disabled={active || Boolean(busy)} onClick={() => void startCheckout('annual')} className="relative rounded-xl border-2 border-blue-700 bg-blue-50 p-4 text-left font-semibold text-blue-950 disabled:cursor-not-allowed disabled:opacity-50"><span className="block text-xl">₹999 / year</span><span className="block text-xs font-semibold text-blue-700">Best value · Save 16% · Just ₹83 / month</span><span className="mt-1 block text-xs font-normal">3 new QR codes included · Valid for 1 full year</span><span className="mt-2 block text-xs font-normal">✓ Guided Review Assistant QR</span><span className="block text-xs font-normal">✓ Print-ready posters (PNG + Print/PDF)</span><span className="block text-xs font-normal">✓ All templates &amp; custom branding</span></button>
            </div>
            <p className="mt-3 text-xs text-slate-500">Both plans include the same features, including scan &amp; review-click tracking and secure QR poster download. They differ only in QR count and validity.</p>
            {busy && <p role="status" className="mt-3 text-sm text-blue-700">Preparing {busy} checkout…</p>}
            <p className="mt-3 text-xs text-slate-500">Secure payment by Cashfree. The server must verify payment with Cashfree before access is activated.</p>
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold">Payment history</h2>
            {data.payments.length ? <div className="mt-4 space-y-3">{data.payments.map((payment) => <article key={payment.id} className="rounded-xl border border-slate-200 p-4 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><strong>{planName(payment.plan_key)} · ₹{(payment.amount_paise / 100).toFixed(2)}</strong><span className="font-semibold">{statusName(payment.status)}</span></div>
              <p className="mt-2 text-xs text-slate-600">Order: {payment.provider_order_id || 'Pending provider reference'} · Created {date(payment.created_at)}</p>
              {payment.provider_payment_id && <p className="mt-1 break-all text-xs text-slate-600">Cashfree payment reference: {payment.provider_payment_id}</p>}
              {payment.verified_at && <p className="mt-1 text-xs text-slate-600">Server verified: {date(payment.verified_at)}</p>}
              {payment.status === 'needs_review' && <p className="mt-2 text-xs text-amber-800">Payment is flagged for support review; access was not granted based on the browser redirect.</p>}
            </article>)}</div> : <p className="mt-3 text-sm text-slate-600">No payment attempts are recorded for this account.</p>}
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold">Subscription periods</h2>
            {data.subscriptions.length ? <div className="mt-3 divide-y divide-slate-100">{data.subscriptions.map((subscription) => <div key={subscription.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm"><span>{planName(subscription.plan_key)} · {statusName(subscription.status)}</span><span className="text-slate-600">{date(subscription.period_start)} – {date(subscription.period_end)}</span></div>)}</div> : <p className="mt-3 text-sm text-slate-600">No subscription periods yet.</p>}
          </section>
        </>}
      </div>
    </main>
  );
}
