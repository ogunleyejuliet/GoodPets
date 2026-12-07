'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  CustomerBookingListItem,
  CustomerBookingsListResult,
  CustomerPaymentHistoryItem,
  CustomerPaymentHistoryResult,
} from '@/lib/bookings-server';

export type BookingsTab = 'all' | 'upcoming' | 'past' | 'payments';

const BOOKING_STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PENDING_PAYMENT', label: 'Pending Payment' },
  { value: 'NEEDS_ATTENTION', label: 'Needs Attention' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'NO_SHOW', label: 'No-Show' },
] as const;

const PAYMENT_STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'SUCCEEDED', label: 'Succeeded' },
  { value: 'INITIATED', label: 'Initiated' },
  { value: 'ABANDONED', label: 'Abandoned' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'DUPLICATE_SUCCESS', label: 'Duplicate' },
] as const;

function formatLagosDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Lagos',
    });
  } catch {
    return iso;
  }
}

function formatChannelLabel(channel: string | null): string {
  if (!channel) return 'Method not selected';
  if (channel === 'bank_transfer') return 'Bank Transfer';
  if (channel === 'card') return 'Card';
  return channel;
}

function getBookingStatusBadgeClass(status: string): string {
  switch (status) {
    case 'CONFIRMED':
    case 'COMPLETED':
      return 'bg-success-container text-on-success-container';
    case 'PENDING_PAYMENT':
      return 'bg-secondary-container text-on-secondary-container';
    case 'NEEDS_ATTENTION':
      return 'bg-warning-container text-on-warning-container';
    case 'EXPIRED':
    case 'NO_SHOW':
      return 'bg-surface-container text-on-surface-variant';
    default:
      return 'bg-surface-container text-on-surface';
  }
}

function getPaymentStatusBadgeClass(status: string): string {
  switch (status) {
    case 'SUCCEEDED':
      return 'bg-success-container text-on-success-container';
    case 'INITIATED':
      return 'bg-secondary-container text-on-secondary-container';
    case 'FAILED':
      return 'bg-error-container text-on-error-container';
    case 'DUPLICATE_SUCCESS':
      return 'bg-warning-container text-on-warning-container';
    case 'ABANDONED':
    default:
      return 'bg-surface-container text-on-surface-variant';
  }
}

export default function BookingsClient({
  initialTab,
  initialStatus,
  initialBookingsData = null,
  initialPaymentsData = null,
}: {
  initialTab: BookingsTab;
  initialStatus: string;
  initialBookingsData?: CustomerBookingsListResult | null;
  initialPaymentsData?: CustomerPaymentHistoryResult | null;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<BookingsTab>(initialTab);
  const [bookingStatusFilter, setBookingStatusFilter] = useState<string>(
    initialTab === 'payments' ? 'all' : initialStatus
  );
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<string>(
    initialTab === 'payments' ? initialStatus : 'all'
  );
  const [bookingPage, setBookingPage] = useState(1);
  const [paymentPage, setPaymentPage] = useState(1);

  const hydratedBookingKeyRef = useRef<string | null>(
    initialTab !== 'payments' && initialBookingsData
      ? `${initialTab}:${initialStatus}:1`
      : null
  );
  const hydratedPaymentKeyRef = useRef<string | null>(
    initialTab === 'payments' && initialPaymentsData
      ? `${initialStatus}:1`
      : null
  );

  const [bookings, setBookings] = useState<CustomerBookingListItem[]>(
    () => initialBookingsData?.bookings ?? []
  );
  const [counts, setCounts] = useState(() => ({
    totalAll: initialBookingsData?.totalAllCount ?? 0,
    upcoming: initialBookingsData?.upcomingCount ?? 0,
    past: initialBookingsData?.pastCount ?? 0,
  }));
  const [bookingPagination, setBookingPagination] = useState(
    () =>
      initialBookingsData?.pagination ?? {
        page: 1,
        limit: 20,
        totalCount: 0,
        totalPages: 1,
      }
  );
  const [loadingBookings, setLoadingBookings] = useState(
    initialTab !== 'payments' && !initialBookingsData
  );
  const [bookingsError, setBookingsError] = useState<string | null>(null);

  const [payments, setPayments] = useState<CustomerPaymentHistoryItem[]>(
    () => initialPaymentsData?.payments ?? []
  );
  const [paymentPagination, setPaymentPagination] = useState(
    () =>
      initialPaymentsData?.pagination ?? {
        page: 1,
        limit: 20,
        totalCount: 0,
        totalPages: 1,
      }
  );
  const [loadingPayments, setLoadingPayments] = useState(
    initialTab === 'payments' && !initialPaymentsData
  );
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  const loadBookings = useCallback(async () => {
    const scope =
      activeTab === 'upcoming' ? 'upcoming' : activeTab === 'past' ? 'past' : 'all';
    setLoadingBookings(true);
    setBookingsError(null);
    try {
      const params = new URLSearchParams({
        scope,
        status: bookingStatusFilter,
        page: String(bookingPage),
        limit: '20',
      });
      const res = await fetch(`/api/dashboard/bookings?${params.toString()}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fbookings');
        return;
      }
      if (!res.ok || !data?.success) {
        setBookingsError(
          data?.error ||
            `Unable to load bookings right now (HTTP ${res.status}). Please refresh or try again.`
        );
        return;
      }
      setBookings(data.bookings || []);
      setCounts({
        totalAll: data.totalAllCount ?? 0,
        upcoming: data.upcomingCount ?? 0,
        past: data.pastCount ?? 0,
      });
      if (data.pagination) {
        setBookingPagination(data.pagination);
      }
    } catch {
      setBookingsError('Network error while loading your bookings. Please try again.');
    } finally {
      setLoadingBookings(false);
    }
  }, [activeTab, bookingStatusFilter, bookingPage, router]);

  const loadPayments = useCallback(async () => {
    setLoadingPayments(true);
    setPaymentsError(null);
    try {
      const params = new URLSearchParams({
        status: paymentStatusFilter,
        page: String(paymentPage),
        limit: '20',
      });
      const res = await fetch(`/api/dashboard/payments?${params.toString()}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fbookings%3Ftab%3Dpayments');
        return;
      }
      if (!res.ok || !data?.success) {
        setPaymentsError(
          data?.error ||
            `Unable to load payment history right now (HTTP ${res.status}). Please refresh or try again.`
        );
        return;
      }
      setPayments(data.payments || []);
      if (data.pagination) {
        setPaymentPagination(data.pagination);
      }
    } catch {
      setPaymentsError('Network error while loading your payment history. Please try again.');
    } finally {
      setLoadingPayments(false);
    }
  }, [paymentStatusFilter, paymentPage, router]);

  useEffect(() => {
    if (activeTab === 'payments') {
      const key = `${paymentStatusFilter}:${paymentPage}`;
      if (hydratedPaymentKeyRef.current === key) {
        return;
      }
      void loadPayments();
    } else {
      const key = `${activeTab}:${bookingStatusFilter}:${bookingPage}`;
      if (hydratedBookingKeyRef.current === key) {
        return;
      }
      void loadBookings();
    }
  }, [
    activeTab,
    bookingStatusFilter,
    bookingPage,
    paymentStatusFilter,
    paymentPage,
    loadBookings,
    loadPayments,
  ]);

  const switchTab = (nextTab: BookingsTab) => {
    hydratedBookingKeyRef.current = null;
    hydratedPaymentKeyRef.current = null;
    setActiveTab(nextTab);
    if (nextTab === 'payments') {
      setPaymentPage(1);
      router.replace('/dashboard/bookings?tab=payments', { scroll: false });
    } else {
      setBookingPage(1);
      router.replace('/dashboard/bookings', { scroll: false });
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <span className="text-xs font-semibold uppercase tracking-wider text-primary block">
            Reservations &amp; Billing
          </span>
          <h1 className="type-headline-small sm:type-headline-medium font-bold text-on-surface">
            My Bookings
          </h1>
          <p className="type-body-medium text-on-surface-variant">
            Track upcoming appointments and stays, review past visits, and inspect your Paystack payment attempts.
          </p>
        </div>

        <Link
          href="/book"
          className="type-label-large inline-flex items-center justify-center px-5 py-2.5 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all shrink-0"
        >
          + Book a Service
        </Link>
      </section>

      {/* Primary Section Tabs (Segmented Control) */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-1.5 shadow-soft flex flex-wrap gap-1" role="tablist" aria-label="Bookings Sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'all'}
          onClick={() => switchTab('all')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer ${
            activeTab === 'all'
              ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
              : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
          }`}
        >
          All Bookings{counts.totalAll > 0 ? ` (${counts.totalAll})` : ''}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'upcoming'}
          onClick={() => switchTab('upcoming')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer ${
            activeTab === 'upcoming'
              ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
              : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
          }`}
        >
          Upcoming &amp; Active{counts.upcoming > 0 ? ` (${counts.upcoming})` : ''}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'past'}
          onClick={() => switchTab('past')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer ${
            activeTab === 'past'
              ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
              : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
          }`}
        >
          Past Bookings{counts.past > 0 ? ` (${counts.past})` : ''}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'payments'}
          onClick={() => switchTab('payments')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer ${
            activeTab === 'payments'
              ? 'bg-background text-primary font-bold border border-outline-variant shadow-soft'
              : 'text-on-surface-variant font-semibold hover:bg-surface-container hover:text-on-surface'
          }`}
        >
          Payment History
        </button>
      </section>

      {/* BOOKINGS TABS */}
      {activeTab !== 'payments' && (
        <section className="space-y-4">
          {/* Status Filter Chips */}
          <div className="flex flex-wrap items-center gap-2" aria-label="Filter bookings by status">
            {BOOKING_STATUS_FILTERS.map((filter) => {
              const selected = bookingStatusFilter === filter.value;
              return (
                <button
                  key={filter.value}
                  type="button"
                  onClick={() => {
                    hydratedBookingKeyRef.current = null;
                    setBookingStatusFilter(filter.value);
                    setBookingPage(1);
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-xs border transition-colors cursor-pointer ${
                    selected
                      ? 'bg-surface-container text-primary border-primary font-bold'
                      : 'bg-surface-container-lowest border-outline-variant text-on-surface-variant font-medium hover:bg-background hover:text-on-surface'
                  }`}
                >
                  {filter.label}
                </button>
              );
            })}
          </div>

          {loadingBookings ? (
            <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-3">
              <div className="h-24 rounded-xl bg-background animate-pulse" />
              <div className="h-24 rounded-xl bg-background animate-pulse" />
              <div className="h-24 rounded-xl bg-background animate-pulse" />
            </div>
          ) : bookingsError ? (
            <div className="bg-error-container border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs font-semibold text-on-error-container">{bookingsError}</p>
              <button
                type="button"
                onClick={() => {
                  hydratedBookingKeyRef.current = null;
                  void loadBookings();
                }}
                className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : bookings.length === 0 ? (
            <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-8 text-center shadow-soft space-y-3">
              {counts.totalAll === 0 ? (
                <>
                  <p className="type-title-medium font-bold text-on-surface">No bookings yet</p>
                  <p className="type-body-small text-on-surface-variant max-w-md mx-auto">
                    Ready to schedule grooming, daycare, or overnight boarding for your pet? Check live availability and book online.
                  </p>
                  <div className="pt-1">
                    <Link
                      href="/book"
                      className="type-label-large inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105"
                    >
                      Book a Service
                    </Link>
                  </div>
                </>
              ) : (
                <>
                  <p className="type-title-medium font-bold text-on-surface">
                    No matching bookings
                  </p>
                  <p className="type-body-small text-on-surface-variant max-w-md mx-auto">
                    No bookings matched your current section or status filter.
                  </p>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        hydratedBookingKeyRef.current = null;
                        setActiveTab('all');
                        setBookingStatusFilter('all');
                        setBookingPage(1);
                      }}
                      className="type-label-medium px-5 py-2.5 rounded-full bg-background border border-outline-variant text-on-surface hover:bg-surface-container cursor-pointer"
                    >
                      Show All Bookings
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {bookings.map((booking) => (
                  <article
                    key={booking.id}
                    className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-sm text-on-surface">
                          {booking.reference}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${getBookingStatusBadgeClass(
                            booking.status
                          )}`}
                        >
                          {booking.statusLabel}
                        </span>
                        {booking.latestPayment && (
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${getPaymentStatusBadgeClass(
                              booking.latestPayment.status
                            )}`}
                          >
                            Payment: {booking.latestPayment.statusLabel}
                          </span>
                        )}
                      </div>

                      <div className="text-sm font-bold text-on-surface">
                        {booking.serviceLabel} · {booking.petNameSnapshot}
                      </div>

                      <div className="text-xs text-on-surface-variant">
                        {booking.scheduleText}
                      </div>

                      <p className="text-xs text-on-surface-variant">
                        {booking.statusDescription}
                      </p>

                      {booking.status === 'PENDING_PAYMENT' && booking.holdExpiresAt && (
                        <p
                          className={`text-xs font-semibold ${
                            booking.isHoldActive ? 'text-primary' : 'text-error'
                          }`}
                        >
                          {booking.isHoldActive
                            ? `Hold active until ${formatLagosDateTime(booking.holdExpiresAt)}`
                            : 'Hold window has elapsed'}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-row md:flex-col items-center md:items-end justify-between gap-3 shrink-0">
                      <div className="md:text-right">
                        <div className="text-lg font-bold text-primary tabular-nums">
                          {booking.formattedTotal}
                        </div>
                        <div className="text-[11px] text-on-surface-variant">
                          {booking.currency} · {booking.paymentAttemptsCount} attempt
                          {booking.paymentAttemptsCount === 1 ? '' : 's'}
                        </div>
                      </div>

                      <Link
                        href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                        className="type-label-medium inline-flex items-center justify-center px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-primary hover:border-primary hover:bg-background transition-colors shrink-0"
                      >
                        View Details →
                      </Link>
                    </div>
                  </article>
                ))}
              </div>

              {bookingPagination.totalPages > 1 && (
                <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 shadow-soft flex items-center justify-between gap-3 text-xs">
                  <span className="text-on-surface-variant">
                    Page {bookingPagination.page} of {bookingPagination.totalPages} ({bookingPagination.totalCount} total)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={bookingPagination.page <= 1}
                      onClick={() => {
                        hydratedBookingKeyRef.current = null;
                        setBookingPage((p) => Math.max(1, p - 1));
                      }}
                      className="px-3.5 py-2 rounded-full bg-background border border-outline-variant text-on-surface hover:bg-surface-container disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={bookingPagination.page >= bookingPagination.totalPages}
                      onClick={() => {
                        hydratedBookingKeyRef.current = null;
                        setBookingPage((p) => Math.min(bookingPagination.totalPages, p + 1));
                      }}
                      className="px-3.5 py-2 rounded-full bg-background border border-outline-variant text-on-surface hover:bg-surface-container disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* PAYMENT HISTORY TAB */}
      {activeTab === 'payments' && (
        <section className="space-y-4">
          <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 sm:p-5 shadow-soft space-y-3">
            <div className="space-y-1">
              <h2 className="type-title-medium font-bold text-on-surface">
                Payment History
              </h2>
              <p className="type-body-small text-on-surface-variant">
                Each row below represents a single Paystack transaction attempt linked to your booking. Abandoned or failed checkout retries are listed separately from verified successful charges.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2" aria-label="Filter payments by status">
              {PAYMENT_STATUS_FILTERS.map((filter) => {
                const selected = paymentStatusFilter === filter.value;
                return (
                  <button
                    key={filter.value}
                    type="button"
                    onClick={() => {
                      hydratedPaymentKeyRef.current = null;
                      setPaymentStatusFilter(filter.value);
                      setPaymentPage(1);
                    }}
                    className={`px-3.5 py-1.5 rounded-full text-xs border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-surface-container text-primary border-primary font-bold'
                        : 'bg-background border-outline-variant text-on-surface-variant font-medium hover:bg-surface-container hover:text-on-surface'
                    }`}
                  >
                    {filter.label}
                  </button>
                );
              })}
            </div>
          </div>

          {loadingPayments ? (
            <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-3">
              <div className="h-20 rounded-xl bg-background animate-pulse" />
              <div className="h-20 rounded-xl bg-background animate-pulse" />
            </div>
          ) : paymentsError ? (
            <div className="bg-error-container border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs font-semibold text-on-error-container">{paymentsError}</p>
              <button
                type="button"
                onClick={() => {
                  hydratedPaymentKeyRef.current = null;
                  void loadPayments();
                }}
                className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : payments.length === 0 ? (
            <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-8 text-center shadow-soft space-y-3">
              <p className="type-title-medium font-bold text-on-surface">
                No payment attempts yet
              </p>
              <p className="type-body-small text-on-surface-variant max-w-md mx-auto">
                No payment attempts match your current view. Payment attempts appear here as soon as you start checkout for a booking.
              </p>
              <div className="pt-1">
                <Link
                  href="/book"
                  className="type-label-large inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105"
                >
                  Book a Service
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {payments.map((payment) => (
                  <article
                    key={payment.id}
                    className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-xs sm:text-sm text-on-surface break-all">
                          {payment.reference}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${getPaymentStatusBadgeClass(
                            payment.status
                          )}`}
                        >
                          {payment.statusLabel}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface-variant text-[11px] font-medium">
                          {formatChannelLabel(payment.channel)}
                        </span>
                      </div>

                      <div className="text-xs font-semibold text-on-surface">
                        Booking{' '}
                        <Link
                          href={`/dashboard/bookings/${encodeURIComponent(payment.bookingReference)}`}
                          className="font-mono text-primary hover:underline"
                        >
                          {payment.bookingReference}
                        </Link>{' '}
                        · {payment.serviceLabel} · {payment.petNameSnapshot}
                      </div>

                      <div className="text-xs text-on-surface-variant">
                        {payment.scheduleText}
                      </div>

                      <div className="text-xs text-on-surface-variant">
                        {payment.statusDescription}
                        {payment.gatewayResponse ? ` · Gateway: ${payment.gatewayResponse}` : ''}
                      </div>

                      <div className="text-[11px] text-on-surface-variant flex flex-wrap gap-x-4 gap-y-1">
                        <span>Initiated: {formatLagosDateTime(payment.initiatedAt)}</span>
                        {payment.paidAt && (
                          <span>Paid: {formatLagosDateTime(payment.paidAt)}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-row md:flex-col items-center md:items-end justify-between gap-3 shrink-0">
                      <div className="md:text-right">
                        <div
                          className={`text-base sm:text-lg font-bold tabular-nums ${
                            payment.status === 'SUCCEEDED'
                              ? 'text-success'
                              : payment.status === 'INITIATED'
                              ? 'text-primary'
                              : 'text-on-surface-variant'
                          }`}
                        >
                          {payment.formattedAmount}
                        </div>
                        <div className="text-[11px] text-on-surface-variant">{payment.currency}</div>
                      </div>

                      <Link
                        href={`/dashboard/bookings/${encodeURIComponent(payment.bookingReference)}`}
                        className="type-label-medium inline-flex items-center justify-center px-4 py-2 rounded-full bg-background border border-outline-variant text-on-surface hover:border-primary hover:text-primary transition-colors shrink-0"
                      >
                        Booking Details →
                      </Link>
                    </div>
                  </article>
                ))}
              </div>

              {paymentPagination.totalPages > 1 && (
                <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 shadow-soft flex items-center justify-between gap-3 text-xs">
                  <span className="text-on-surface-variant">
                    Page {paymentPagination.page} of {paymentPagination.totalPages} ({paymentPagination.totalCount} attempts)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={paymentPagination.page <= 1}
                      onClick={() => {
                        hydratedPaymentKeyRef.current = null;
                        setPaymentPage((p) => Math.max(1, p - 1));
                      }}
                      className="px-3.5 py-2 rounded-full bg-background border border-outline-variant text-on-surface hover:bg-surface-container disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={paymentPagination.page >= paymentPagination.totalPages}
                      onClick={() => {
                        hydratedPaymentKeyRef.current = null;
                        setPaymentPage((p) => Math.min(paymentPagination.totalPages, p + 1));
                      }}
                      className="px-3.5 py-2 rounded-full bg-background border border-outline-variant text-on-surface hover:bg-surface-container disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
