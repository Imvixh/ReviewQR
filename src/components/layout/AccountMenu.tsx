'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { setStoredUser } from '@/lib/data-store';

interface AccountMenuProps {
  /** Called after a successful sign-out so the host page can reset state. */
  onSignedOut?: () => void;
}

/**
 * Compact account menu shown ONLY when a Supabase session exists.
 *
 * There is deliberately no signed-out state and no public sign-in button
 * here: sign-in happens only inside the QR Studio download modal, so this
 * menu renders nothing for guests.
 */
export const AccountMenu: React.FC<AccountMenuProps> = ({ onSignedOut }) => {
  const [email, setEmail] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const supabase = createClient();
    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) setEmail(data.session?.user?.email ?? null);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      setEmail(session?.user?.email ?? null);
    });
    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open ]);

  if (!email) return null;

  const initials = email.slice(0, 2).toUpperCase();

  const handleLogout = async () => {
    setLogoutError(null);
    setIsLoggingOut(true);
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      setStoredUser(null);
      setEmail(null);
      setOpen(false);
      onSignedOut?.();
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : 'Could not log out. Please try again.');
    } finally {
      setIsLoggingOut(false);
    }
  };

  const menuLinkClass =
    'flex items-center gap-2 px-4 py-2.5 text-xs text-slate-700 hover:bg-slate-50';

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        className="flex items-center gap-2 rounded-full py-1 pl-1 pr-2 transition-colors hover:bg-slate-100"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#005BBF] text-xs font-bold text-white shadow-sm">
          {initials}
        </span>
        <span className="material-symbols-outlined text-sm text-slate-400">arrow_drop_down</span>
      </button>

      {open && (
        <div className="absolute right-0 z-[80] mt-2 w-60 rounded-2xl border border-slate-100 bg-white py-2 shadow-xl" role="menu">
          {logoutError && (
            <p className="px-4 py-2 text-xs text-red-700" role="alert">
              {logoutError}
            </p>
          )}
          <div className="border-b border-slate-100 px-4 py-2">
            <p className="text-[11px] font-bold uppercase tracking-wide text-[#565E74]">Signed in</p>
            <p className="truncate text-xs font-semibold text-[#0B1C30]">{email}</p>
          </div>
          <Link href="/dashboard" onClick={() => setOpen(false)} className={menuLinkClass} role="menuitem">
            <span className="material-symbols-outlined text-[18px]">grid_view</span>
            <span>Dashboard</span>
          </Link>
          <Link href="/my-qr-codes" onClick={() => setOpen(false)} className={menuLinkClass} role="menuitem">
            <span className="material-symbols-outlined text-[18px]">qr_code_2</span>
            <span>My QR Codes</span>
          </Link>
          <Link href="/subscription" onClick={() => setOpen(false)} className={menuLinkClass} role="menuitem">
            <span className="material-symbols-outlined text-[18px]">workspace_premium</span>
            <span>Subscription &amp; billing</span>
          </Link>
          <div className="mt-1 border-t border-slate-100 pt-1">
            <button
              type="button"
              onClick={handleLogout}
              disabled={isLoggingOut}
              className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs font-medium text-red-600 hover:bg-red-50"
              role="menuitem"
            >
              <span className="material-symbols-outlined text-[18px]">logout</span>
              <span>{isLoggingOut ? 'Logging out…' : 'Log Out'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
