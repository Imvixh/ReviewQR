'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type PlanId = 'monthly' | 'yearly';

interface CashfreeInstance {
  checkout: (options: {
    paymentSessionId: string;
    redirectTarget: string;
  }) => Promise<unknown>;
}

declare global {
  interface Window {
    Cashfree?: (options: { mode: string }) => CashfreeInstance;
  }
}

const CHECKOUT_SCRIPT = 'https://sdk.cashfree.com/js/v3/cashfree.js';

function loadCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Cashfree) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SCRIPT;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

const PAID_FEATURES = [
  'Guided Review Assistant QR (Paid QR)',
  'Scan & review-click tracking',
  'Download print-ready QR posters',
  'All poster templates & custom branding',
];

export default function PricingSection() {
  const [busyPlan, setBusyPlan] = useState<PlanId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [activeUntil, setActiveUntil] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/billing/subscription', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (data.active && data.currentPeriodEnd) {
        setActiveUntil(new Date(data.currentPeriodEnd).toLocaleDateString('en-IN'));
      }
    } catch {
      // Status is informational on the marketing page; ignore failures.
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleBuy = async (plan: PlanId) => {
    setMessage(null);
    setBusyPlan(plan);
    try {
      const checkoutResponse = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan }),
      });
      const checkout = await checkoutResponse.json().catch(() => ({}));

      if (checkoutResponse.status === 401) {
        setMessage(
          'Please sign in first: open QR Studio, create your QR with your account, then return here to subscribe.'
        );
        return;
      }
      if (!checkoutResponse.ok || !checkout.orderId || !checkout.paymentSessionId) {
        setMessage(
          checkout.code === 'CASHFREE_NOT_CONFIGURED'
            ? 'Payments are not live yet. Please check back soon.'
            : 'Could not start checkout. Please try again.'
        );
        return;
      }

      const loaded = await loadCheckoutScript();
      if (!loaded || !window.Cashfree) {
        setMessage('Payment window could not be loaded. Please check your connection and try again.');
        return;
      }

      const cashfree = window.Cashfree({ mode: checkout.mode || 'sandbox' });
      try {
        await cashfree.checkout({
          paymentSessionId: checkout.paymentSessionId,
          redirectTarget: '_modal',
        });
      } catch {
        setMessage('Payment was not completed. Please try again.');
        return;
      }

      // The modal has closed — ask the server to verify the order with
      // Cashfree. Only a server-confirmed PAID order activates the plan.
      const verifyResponse = await fetch('/api/billing/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: checkout.orderId }),
      });
      if (verifyResponse.ok) {
        setMessage('Payment successful! Your subscription is active — paid QR downloads are now unlocked.');
        await refreshStatus();
      } else {
        setMessage(
          'Payment not confirmed yet. If you completed the payment, activation can take a few moments — please refresh, and contact support if it does not activate.'
        );
      }
    } catch {
      setMessage('Could not start checkout. Please try again.');
    } finally {
      setBusyPlan(null);
    }
  };

  return (
    <section className="w-full py-20 lg:py-28 bg-white border-y border-outline" id="pricing">
      <div className="max-w-7xl mx-auto px-6 lg:px-12">
        <div className="text-center max-w-3xl mx-auto mb-14">
          <span className="text-xs font-bold uppercase tracking-wider text-primary font-mono block mb-2">
            Pricing
          </span>
          <h2 className="font-display font-extrabold text-3xl sm:text-4xl text-navy mb-4">
            Simple pricing for every business
          </h2>
          <p className="text-base sm:text-lg text-secondary leading-relaxed">
            Start free with a direct review QR. Upgrade to unlock the Guided Review
            Assistant and paid QR poster downloads.
          </p>
          {activeUntil && (
            <p className="mt-4 inline-block rounded-full bg-emerald-100 px-4 py-1.5 text-sm font-bold text-emerald-800" role="status">
              Your subscription is active until {activeUntil}
            </p>
          )}
        </div>

        <div className="grid gap-6 md:grid-cols-3 max-w-5xl mx-auto items-stretch">
          {/* Free */}
          <div className="rounded-2xl border border-outline bg-white shadow-subtle-card p-8 flex flex-col">
            <h3 className="font-display font-bold text-lg text-navy mb-1">Free</h3>
            <p className="text-sm text-secondary mb-6">Direct Google Review QR</p>
            <p className="mb-6">
              <span className="font-display font-extrabold text-4xl text-navy">₹0</span>
              <span className="text-secondary text-sm"> / forever</span>
            </p>
            <ul className="space-y-3 text-sm text-secondary mb-8">
              <li>Direct QR opens your Google review link</li>
              <li>Basic poster templates</li>
              <li>Download your direct QR poster</li>
            </ul>
            <Link
              href="/create-qr"
              className="mt-auto inline-flex items-center justify-center px-6 py-3.5 rounded-xl bg-white border border-outline text-navy font-display font-bold hover:bg-slate-50 transition-all"
            >
              Create Free QR
            </Link>
          </div>

          {/* Monthly */}
          <div className="rounded-2xl border-2 border-primary bg-white shadow-subtle-card p-8 flex flex-col">
            <h3 className="font-display font-bold text-lg text-navy mb-1">Monthly</h3>
            <p className="text-sm text-secondary mb-6">Full Guided Review Assistant</p>
            <p className="mb-6">
              <span className="font-display font-extrabold text-4xl text-navy">₹99</span>
              <span className="text-secondary text-sm"> / month</span>
            </p>
            <ul className="space-y-3 text-sm text-secondary mb-8">
              {PAID_FEATURES.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => handleBuy('monthly')}
              disabled={busyPlan !== null}
              className="mt-auto inline-flex items-center justify-center px-6 py-3.5 rounded-xl bg-primary text-white font-display font-bold shadow-lg shadow-primary/25 hover:bg-primary-hover transition-all disabled:opacity-60"
            >
              {busyPlan === 'monthly' ? 'Starting checkout…' : 'Subscribe — ₹99/month'}
            </button>
          </div>

          {/* Yearly */}
          <div className="rounded-2xl border border-outline bg-white shadow-subtle-card p-8 flex flex-col">
            <h3 className="font-display font-bold text-lg text-navy mb-1">
              Yearly <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">Best value</span>
            </h3>
            <p className="text-sm text-secondary mb-6">Full Guided Review Assistant</p>
            <p className="mb-6">
              <span className="font-display font-extrabold text-4xl text-navy">₹999</span>
              <span className="text-secondary text-sm"> / year</span>
            </p>
            <ul className="space-y-3 text-sm text-secondary mb-8">
              {PAID_FEATURES.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
              <li>Two months free compared to monthly</li>
            </ul>
            <button
              type="button"
              onClick={() => handleBuy('yearly')}
              disabled={busyPlan !== null}
              className="mt-auto inline-flex items-center justify-center px-6 py-3.5 rounded-xl bg-navy text-white font-display font-bold hover:opacity-90 transition-all disabled:opacity-60"
            >
              {busyPlan === 'yearly' ? 'Starting checkout…' : 'Subscribe — ₹999/year'}
            </button>
          </div>
        </div>

        {message && (
          <p className="mt-8 text-center text-sm font-semibold text-navy" role="status">
            {message}
          </p>
        )}
        <p className="mt-4 text-center text-xs text-secondary">
          Secure payments by Cashfree (UPI, cards, netbanking). Paid QR downloads unlock
          only after your payment is confirmed.
        </p>
      </div>
    </section>
  );
}
