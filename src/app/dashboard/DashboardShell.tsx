'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useToast } from '@/app/ToastProvider';
import { ACCOUNT_DELETION_LOCK_EVENT } from '@/lib/account-deletion-ui';

const AUTH_STORAGE_KEY = 'goodpets_customer_session';

export interface DashboardCustomerHeader {
  id: string;
  customerId: string | null;
  name: string | null;
  email: string;
}

interface FutureNavItem {
  label: string;
  phaseHint: string;
}

const PLANNED_SECTIONS: FutureNavItem[] = [
  { label: 'Support', phaseHint: 'Coming soon' },
  { label: 'Account & Security', phaseHint: 'Coming soon' },
];

/**
 * Customer-only restriction screen rendered on /dashboard when signed in as FRONT_DESK or MANAGER.
 * Prevents redirect loops and offers working navigation home or explicit sign-out.
 */
export function StaffRestrictionView({ role }: { role: string }) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const handleSignOut = async () => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const res = await fetch('/api/auth/signout', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setSignOutError(
          data?.error ||
            'Could not confirm sign-out with the server. Your session may still be active; please try again.'
        );
        return;
      }
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      }
      router.push('/auth?mode=login&returnUrl=%2Fdashboard');
      router.refresh();
    } catch {
      setSignOutError(
        'Could not confirm sign-out with the server due to a network error. Please try again.'
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-on-background flex flex-col font-sans overflow-x-hidden">
      <header className="bg-surface-container-lowest border-b border-outline-variant">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between">
          <Link href="/" className="flex items-center p-1 rounded-xl" aria-label="Good Pets Home">
            <Image
              src="/images/logo.svg"
              alt="Good Pets"
              width={150}
              height={35}
              priority
              className="h-9 w-auto object-contain"
            />
          </Link>
          <Link
            href="/"
            className="type-label-large text-on-surface-variant hover:text-primary transition-colors"
          >
            Back to Website
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-lg w-full bg-surface-container-lowest border border-outline-variant rounded-3xl p-8 shadow-soft space-y-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-error-container text-on-error-container flex items-center justify-center mx-auto font-bold text-lg">
            403
          </div>
          <div className="space-y-2">
            <h1 className="type-headline-medium font-bold text-on-surface">
              Customer Account Required
            </h1>
            <p className="type-body-medium text-on-surface-variant leading-relaxed">
              The customer dashboard is restricted to pet owner accounts (<span className="font-semibold text-on-surface">CUSTOMER</span>). Your current session has role <span className="font-semibold text-on-surface">{role}</span>, so customer dashboard data is not accessible here.
            </p>
          </div>

          {signOutError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-error-container text-xs text-on-error-container font-semibold"
            >
              {signOutError}
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Link
              href="/"
              className="w-full sm:w-auto type-label-large px-6 py-3 rounded-full bg-primary text-on-primary hover:brightness-105 transition-all text-center"
            >
              Return to Home
            </Link>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
              className="w-full sm:w-auto type-label-large px-6 py-3 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              {signingOut ? 'Signing out...' : 'Sign Out'}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function DashboardShell({
  customer,
  children,
}: {
  customer: DashboardCustomerHeader;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { showToast } = useToast();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [accountDeletionLocked, setAccountDeletionLocked] = useState(false);
  const checkingSessionRef = useRef(false);
  const accountDeletionLockedRef = useRef(false);

  const isOverviewActive = pathname === '/dashboard';
  const isProfileActive = pathname.startsWith('/dashboard/profile');
  const isPetsActive = pathname.startsWith('/dashboard/pets');
  const isBookingsActive = pathname.startsWith('/dashboard/bookings');

  // Keep local session mirror aligned for existing UI flows without trusting it as auth
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(
          AUTH_STORAGE_KEY,
          JSON.stringify({
            id: customer.id,
            customerId: customer.customerId,
            name: customer.name || customer.email.split('@')[0],
            email: customer.email,
            role: 'CUSTOMER',
          })
        );
      } catch {
        // Ignore storage errors in restricted browser contexts
      }
    }
  }, [customer.id, customer.customerId, customer.name, customer.email]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleAccountDeletionRequested = () => {
      accountDeletionLockedRef.current = true;
      setAccountDeletionLocked(true);
      try {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      } catch {
        // Ignore storage errors in restricted browser contexts
      }
    };

    window.addEventListener(ACCOUNT_DELETION_LOCK_EVENT, handleAccountDeletionRequested);
    return () => {
      window.removeEventListener(ACCOUNT_DELETION_LOCK_EVENT, handleAccountDeletionRequested);
    };
  }, []);

  // React to the lock state through reactive state (not the ref) so every dashboard
  // subroute is redirected once deletion has been requested.
  useEffect(() => {
    if (!accountDeletionLocked) return;
    if (pathname.startsWith('/dashboard')) {
      router.replace('/account-deletion-confirmation');
    }
  }, [accountDeletionLocked, pathname, router]);

  // Cross-tab session check via /api/dashboard/overview when window regains focus or becomes visible
  const syncDashboardSession = useCallback(async () => {
    if (checkingSessionRef.current || accountDeletionLockedRef.current) return;
    checkingSessionRef.current = true;
    try {
      const res = await fetch('/api/dashboard/overview', { cache: 'no-store' });
      if (accountDeletionLockedRef.current) return;
      if (res.status === 401) {
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem(AUTH_STORAGE_KEY);
        }
        router.replace('/auth?mode=login&returnUrl=%2Fdashboard');
        return;
      }
      if (res.status === 403) {
        router.refresh();
        return;
      }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const latestUserId = data?.overview?.profile?.id;
        if (latestUserId && latestUserId !== customer.id) {
          showToast('Active account updated. Refreshing your dashboard overview.', {
            variant: 'info',
          });
          router.refresh();
        }
      }
    } catch {
      // Transient offline state does not falsely log out user
    } finally {
      checkingSessionRef.current = false;
    }
  }, [customer.id, router, showToast]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      void syncDashboardSession();
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('pageshow', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('pageshow', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [syncDashboardSession]);

  const handleSignOut = async () => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const res = await fetch('/api/auth/signout', { method: 'POST' });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        setSignOutError(
          data?.error ||
            'Could not confirm sign-out with the server. Your session is still active; please try again.'
        );
        return;
      }

      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      }

      router.push('/auth?mode=login');
      router.refresh();
    } catch {
      setSignOutError(
        'Could not confirm sign-out with the server due to a network error. Your session may still be active; please try again.'
      );
    } finally {
      setSigningOut(false);
    }
  };

  const initialLetter = (customer.name || customer.email || 'C').trim().charAt(0).toUpperCase();

  return (
    <div className="min-h-screen md:h-screen supports-[height:100dvh]:md:h-[100dvh] md:overflow-hidden bg-background text-on-background flex flex-col font-sans selection:bg-primary-container selection:text-on-primary-container">
      {/* Mobile Sticky Header */}
      <header className="md:hidden sticky top-0 z-40 bg-surface-container-lowest border-b border-outline-variant">
        <div className="px-4 h-16 flex items-center justify-between gap-3">
          <Link
            href="/"
            className="flex items-center shrink-0 p-1 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Good Pets Home"
          >
            <Image
              src="/images/logo.svg"
              alt="Good Pets"
              width={140}
              height={33}
              priority
              className="h-8 w-auto object-contain"
            />
          </Link>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/book"
              className="type-label-medium inline-flex items-center justify-center min-h-[38px] bg-primary text-on-primary px-4 py-1.5 rounded-full shadow-soft hover:brightness-105"
            >
              Book
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label="Toggle dashboard navigation"
              aria-expanded={mobileMenuOpen}
              className="min-h-[42px] min-w-[42px] inline-flex items-center justify-center rounded-xl bg-background border border-outline-variant text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
            >
              {mobileMenuOpen ? (
                <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              ) : (
                <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              )}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="max-h-[calc(100vh-4rem)] supports-[height:100dvh]:max-h-[calc(100dvh-4rem)] overflow-y-auto bg-surface-container-lowest border-t border-outline-variant px-4 pt-3.5 pb-6 space-y-4 shadow-medium">
            <div className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-2xl bg-background border border-outline-variant">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-9 h-9 rounded-full bg-surface-container text-primary font-bold text-xs flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  {initialLetter}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-on-surface truncate">
                    {customer.name || 'Customer'}
                  </div>
                  <div className="text-xs text-on-surface-variant truncate">{customer.email}</div>
                </div>
              </div>
              {customer.customerId && (
                <span className="px-2.5 py-1 rounded-full bg-surface-container-lowest border border-outline-variant text-[11px] font-mono font-semibold text-on-surface-variant shrink-0">
                  #{customer.customerId}
                </span>
              )}
            </div>

            <nav className="flex flex-col space-y-1" aria-label="Mobile Dashboard Navigation">
              <Link
                href="/dashboard"
                aria-current={isOverviewActive ? 'page' : undefined}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center justify-between min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm transition-colors ${
                  isOverviewActive
                    ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
                    : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {isOverviewActive && (
                    <span className="w-1 h-4 rounded-full bg-primary shrink-0" aria-hidden="true" />
                  )}
                  <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="3" y="3" width="7" height="7" rx="1.5" />
                    <rect x="14" y="3" width="7" height="7" rx="1.5" />
                    <rect x="3" y="14" width="7" height="7" rx="1.5" />
                    <rect x="14" y="14" width="7" height="7" rx="1.5" />
                  </svg>
                  <span>Overview</span>
                </span>
                {!isOverviewActive && <span className="text-xs">← Overview</span>}
              </Link>

              <Link
                href="/dashboard/profile"
                aria-current={isProfileActive ? 'page' : undefined}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center justify-between min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm transition-colors ${
                  isProfileActive
                    ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
                    : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {isProfileActive && (
                    <span className="w-1 h-4 rounded-full bg-primary shrink-0" aria-hidden="true" />
                  )}
                  <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="8" r="4" />
                    <path strokeLinecap="round" d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
                  </svg>
                  <span>My Profile</span>
                </span>
              </Link>

              <Link
                href="/dashboard/pets"
                aria-current={isPetsActive ? 'page' : undefined}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center justify-between min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm transition-colors ${
                  isPetsActive
                    ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
                    : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {isPetsActive && (
                    <span className="w-1 h-4 rounded-full bg-primary shrink-0" aria-hidden="true" />
                  )}
                  <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="14" r="4" />
                    <circle cx="6.5" cy="9.5" r="1.5" />
                    <circle cx="17.5" cy="9.5" r="1.5" />
                    <circle cx="10" cy="6.5" r="1.5" />
                    <circle cx="14" cy="6.5" r="1.5" />
                  </svg>
                  <span>My Pets</span>
                </span>
              </Link>

              <Link
                href="/dashboard/bookings"
                aria-current={isBookingsActive ? 'page' : undefined}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center justify-between min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm transition-colors ${
                  isBookingsActive
                    ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
                    : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {isBookingsActive && (
                    <span className="w-1 h-4 rounded-full bg-primary shrink-0" aria-hidden="true" />
                  )}
                  <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="17" rx="2" />
                    <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
                  </svg>
                  <span>My Bookings</span>
                </span>
              </Link>

              <div className="pt-3 mt-2 border-t border-outline-variant space-y-0.5">
                <div className="px-3.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                  Upcoming Features
                </div>
                {PLANNED_SECTIONS.map((item) => (
                  <span
                    key={item.label}
                    aria-disabled="true"
                    className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-sm text-on-surface-variant cursor-not-allowed select-none"
                  >
                    <span className="truncate">{item.label}</span>
                    <span className="px-2 py-0.5 rounded-full bg-surface-container text-[11px] font-medium text-on-surface-variant shrink-0">
                      {item.phaseHint}
                    </span>
                  </span>
                ))}
              </div>
            </nav>

            <div className="pt-2 flex flex-col gap-2 border-t border-outline-variant">
              <Link
                href="/book"
                onClick={() => setMobileMenuOpen(false)}
                className="type-label-large w-full min-h-[44px] inline-flex items-center justify-center py-2.5 bg-primary text-on-primary rounded-full shadow-soft"
              >
                Book a Service
              </Link>
              <Link
                href="/"
                onClick={() => setMobileMenuOpen(false)}
                className="type-label-large w-full min-h-[44px] inline-flex items-center justify-center py-2.5 rounded-full bg-background border border-outline-variant text-on-surface"
              >
                Back to Website
              </Link>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="type-label-large w-full min-h-[44px] inline-flex items-center justify-center py-2.5 rounded-full bg-error-container text-on-error-container disabled:opacity-50 cursor-pointer"
              >
                {signingOut ? 'Signing out...' : 'Sign Out'}
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Main Workspace: Full-Height Connected Sidebar + Content Canvas */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        {/* Desktop Full-Height Sidebar */}
        <aside className="hidden md:flex md:flex-col md:w-64 md:h-full md:overflow-hidden shrink-0 bg-background border-r border-outline-variant">
          {/* Sidebar Brand Logo */}
          <div className="shrink-0 px-6 pt-6 pb-5 border-b border-outline-variant">
            <Link
              href="/"
              className="inline-flex items-center p-1 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              aria-label="Good Pets Home"
            >
              <Image
                src="/images/logo.svg"
                alt="Good Pets"
                width={148}
                height={34}
                priority
                className="h-8 w-auto object-contain"
              />
            </Link>
          </div>

          {/* Primary Navigation */}
          <nav
            className="flex-1 min-h-0 overflow-y-auto px-3.5 py-5 space-y-1.5"
            aria-label="Dashboard Navigation"
          >
            <Link
              href="/dashboard"
              aria-current={isOverviewActive ? 'page' : undefined}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all ${
                isOverviewActive
                  ? 'bg-surface-container-lowest text-primary font-bold border border-outline-variant shadow-soft'
                  : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
              }`}
            >
              {isOverviewActive && (
                <span className="w-1 h-5 rounded-full bg-primary shrink-0" aria-hidden="true" />
              )}
              <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
              <span className="truncate">Overview</span>
            </Link>

            <Link
              href="/dashboard/profile"
              aria-current={isProfileActive ? 'page' : undefined}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all ${
                isProfileActive
                  ? 'bg-surface-container-lowest text-primary font-bold border border-outline-variant shadow-soft'
                  : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
              }`}
            >
              {isProfileActive && (
                <span className="w-1 h-5 rounded-full bg-primary shrink-0" aria-hidden="true" />
              )}
              <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="8" r="4" />
                <path strokeLinecap="round" d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
              </svg>
              <span className="truncate">My Profile</span>
            </Link>

            <Link
              href="/dashboard/pets"
              aria-current={isPetsActive ? 'page' : undefined}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all ${
                isPetsActive
                  ? 'bg-surface-container-lowest text-primary font-bold border border-outline-variant shadow-soft'
                  : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
              }`}
            >
              {isPetsActive && (
                <span className="w-1 h-5 rounded-full bg-primary shrink-0" aria-hidden="true" />
              )}
              <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="14" r="4" />
                <circle cx="6.5" cy="9.5" r="1.5" />
                <circle cx="17.5" cy="9.5" r="1.5" />
                <circle cx="10" cy="6.5" r="1.5" />
                <circle cx="14" cy="6.5" r="1.5" />
              </svg>
              <span className="truncate">My Pets</span>
            </Link>

            <Link
              href="/dashboard/bookings"
              aria-current={isBookingsActive ? 'page' : undefined}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all ${
                isBookingsActive
                  ? 'bg-surface-container-lowest text-primary font-bold border border-outline-variant shadow-soft'
                  : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
              }`}
            >
              {isBookingsActive && (
                <span className="w-1 h-5 rounded-full bg-primary shrink-0" aria-hidden="true" />
              )}
              <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
              <span className="truncate">My Bookings</span>
            </Link>

            <div className="pt-4 mt-3 border-t border-outline-variant space-y-1">
              <div className="px-3.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                Upcoming Features
              </div>
              {PLANNED_SECTIONS.map((item) => (
                <span
                  key={item.label}
                  aria-disabled="true"
                  className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-sm text-on-surface-variant cursor-not-allowed select-none"
                >
                  <span className="truncate">{item.label}</span>
                  <span className="px-2 py-0.5 rounded-full bg-surface-container text-[11px] font-medium text-on-surface-variant shrink-0">
                    {item.phaseHint}
                  </span>
                </span>
              ))}
            </div>
          </nav>

          {/* Bottom-Anchored Account & Sign Out */}
          <div className="shrink-0 p-4 border-t border-outline-variant space-y-2.5 bg-background">
            <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-surface-container-lowest border border-outline-variant">
              <div
                className="w-9 h-9 rounded-full bg-surface-container text-primary font-bold text-xs flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                {initialLetter}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-on-surface truncate">
                  {customer.name || 'Customer'}
                </div>
                <div className="text-[11px] text-on-surface-variant truncate">{customer.email}</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center px-2.5 py-2 rounded-xl bg-surface-container-lowest border border-outline-variant text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-background transition-colors text-center"
              >
                Website
              </Link>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="inline-flex items-center justify-center px-2.5 py-2 rounded-xl bg-surface-container-lowest border border-outline-variant text-xs font-semibold text-on-surface-variant hover:bg-error-container hover:text-on-error-container transition-colors disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                {signingOut ? 'Signing out...' : 'Sign Out'}
              </button>
            </div>
          </div>
        </aside>

        {/* Main Dashboard Column */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col md:h-full md:overflow-y-auto">
          <div className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-6 sm:py-8 space-y-6">
            {signOutError && (
              <div
                role="alert"
                aria-live="assertive"
                className="p-4 rounded-2xl bg-error-container border border-outline-variant text-xs text-on-error-container flex items-center justify-between gap-4 shadow-soft"
              >
                <span className="font-semibold">{signOutError}</span>
                <button
                  type="button"
                  onClick={() => setSignOutError(null)}
                  className="font-bold underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            <main className="min-w-0 space-y-6 overflow-x-hidden">
              {children}
            </main>
          </div>

          <footer className="py-5 border-t border-outline-variant bg-background text-center text-xs text-on-surface-variant">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10">
              <p>© {new Date().getFullYear()} Good Pets Ltd. Victoria Island, Lagos.</p>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
