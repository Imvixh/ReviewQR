'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type EnrolledTotp = { id: string; qr_code: string; secret: string };

export default function OtpSetupForm() {
  const router = useRouter();
  const [factor, setFactor] = useState<EnrolledTotp | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const supabase = createClient();
        const { data: factors, error: factorsError } = await supabase.auth.mfa.listFactors();
        if (factorsError) throw factorsError;
        for (const pending of factors.all.filter((factor) => factor.factor_type === 'totp' && factor.status === 'unverified')) {
          const { error: removeError } = await supabase.auth.mfa.unenroll({ factorId: pending.id });
          if (removeError) throw removeError;
        }
        const { data, error: enrollError } = await supabase.auth.mfa.enroll({
          factorType: 'totp',
          friendlyName: 'Revvly Super Admin',
        });
        if (enrollError) throw enrollError;
        if (!data.totp?.qr_code || !data.totp.secret || !data.id) {
          throw new Error('Authenticator setup could not be started.');
        }
        if (!cancelled) setFactor({ id: data.id, qr_code: data.totp.qr_code, secret: data.totp.secret });
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Authenticator setup failed.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const handleVerify = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!factor || !/^\d{6}$/.test(code)) return;
    setError(null);
    setVerifying(true);
    try {
      const supabase = createClient();
      const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: factor.id });
      if (challengeError) throw challengeError;
      const { error: verifyError } = await supabase.auth.mfa.verify({
        factorId: factor.id,
        challengeId: challenge.id,
        code,
      });
      if (verifyError) throw verifyError;
      router.refresh();
      router.replace('/super-admin');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Authenticator code verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#080E1A] text-white flex items-center justify-center p-4 font-sans">
      <section className="w-full max-w-md rounded-3xl border border-slate-700/60 bg-[#0F172A]/90 p-6 sm:p-8 shadow-2xl space-y-5">
        <header className="text-center space-y-2">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-sky-700 text-2xl">🔐</div>
          <h1 className="text-lg font-bold">Set up Super Admin two-factor authentication</h1>
          <p className="text-sm text-slate-400">Scan with an authenticator app, then enter its six-digit code. Admin access stays locked until verification succeeds.</p>
        </header>
        {loading && <p role="status" className="text-center text-sm text-slate-300">Preparing secure authenticator setup…</p>}
        {factor && <>
          <div className="flex justify-center rounded-2xl bg-white p-4"><img src={factor.qr_code} alt="Authenticator enrollment QR code" className="h-48 w-48" /></div>
          <div className="rounded-xl border border-slate-700 bg-slate-900 p-3 text-center">
            <p className="mb-1 text-[10px] uppercase text-slate-400">Manual setup key</p>
            <code className="select-all break-all text-xs text-sky-300">{factor.secret}</code>
          </div>
          <form onSubmit={handleVerify} className="space-y-3">
            <label className="block text-xs font-semibold text-slate-300">Authenticator code
              <input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-3 text-center font-mono text-xl tracking-[0.5em]" />
            </label>
            <button disabled={verifying || code.length !== 6} className="w-full rounded-xl bg-sky-700 px-4 py-3 text-sm font-bold disabled:opacity-50">{verifying ? 'Verifying…' : 'Verify and enable MFA'}</button>
          </form>
        </>}
        {error && <p role="alert" className="rounded-xl border border-red-800 bg-red-950/60 p-3 text-sm text-red-200">{error}</p>}
      </section>
    </main>
  );
}
