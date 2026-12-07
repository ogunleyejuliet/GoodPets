'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { CustomerBookingDetail } from '@/lib/bookings-server';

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
    default:
      return 'bg-surface-container text-on-surface-variant';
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

function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0');
  const secs = (seconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

export default function BookingDetailClient({
  initialBooking,
}: {
  initialBooking: CustomerBookingDetail;
}) {
  const router = useRouter();
  const [booking, setBooking] = useState<CustomerBookingDetail>(initialBooking);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [channel, setChannel] = useState<'card' | 'bank_transfer'>('card');
  const [initializingPayment, setInitializingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  useEffect(() => {
    setBooking(initialBooking);
  }, [initialBooking]);

  useEffect(() => {
    if (booking.status !== 'PENDING_PAYMENT' || !booking.holdExpiresAt) {
      return;
    }
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [booking.status, booking.holdExpiresAt]);

  const holdExpiryMs = booking.holdExpiresAt
    ? new Date(booking.holdExpiresAt).getTime()
    : null;
  const remainingHoldSeconds =
    booking.status === 'PENDING_PAYMENT' && holdExpiryMs !== null
      ? Math.max(0, Math.floor((holdExpiryMs - nowMs) / 1000))
      : 0;
  const isHoldCurrentlyActive =
    booking.status === 'PENDING_PAYMENT' &&
    holdExpiryMs !== null &&
    holdExpiryMs > nowMs;

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const res = await fetch(
        `/api/dashboard/bookings/${encodeURIComponent(booking.reference)}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push(
          `/auth?mode=login&returnUrl=${encodeURIComponent(
            `/dashboard/bookings/${booking.reference}`
          )}`
        );
        return;
      }
      if (!res.ok || !data?.success || !data?.booking) {
        setRefreshError(data?.error || 'Could not refresh booking details.');
        return;
      }
      setBooking(data.booking);
      setNowMs(Date.now());
    } catch {
      setRefreshError('Network error while refreshing booking details.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleRetryPayment = async () => {
    if (!isHoldCurrentlyActive) {
      return;
    }
    setInitializingPayment(true);
    setPaymentError(null);

    try {
      const callbackUrl =
        typeof window !== 'undefined'
          ? `${window.location.origin}/book?bookingRef=${encodeURIComponent(booking.reference)}`
          : undefined;

      const res = await fetch('/api/payments/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingReference: booking.reference,
          channel,
          callbackUrl,
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push(
          `/auth?mode=login&returnUrl=${encodeURIComponent(
            `/dashboard/bookings/${booking.reference}`
          )}`
        );
        return;
      }

      if (!res.ok || !data?.success || !data?.authorizationUrl) {
        setPaymentError(
          data?.error || 'Unable to start Paystack checkout. Please review booking status.'
        );
        void handleRefresh();
        return;
      }

      if (typeof window !== 'undefined') {
        window.location.assign(data.authorizationUrl);
      }
    } catch {
      setPaymentError('Network error while connecting to payment service. Please try again.');
    } finally {
      setInitializingPayment(false);
    }
  };

  const quantityUnitLabel =
    booking.serviceType === 'GROOMING'
      ? 'session (90 mins)'
      : booking.serviceType === 'DAYCARE'
      ? booking.quantity === 1
        ? 'day'
        : 'days'
      : booking.quantity === 1
      ? 'night'
      : 'nights';

  return (
    <div className="space-y-6">
      {/* Top Breadcrumb & Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/dashboard/bookings"
          className="type-label-large inline-flex items-center gap-1.5 text-primary hover:underline"
        >
          ← Back to My Bookings
        </Link>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface shadow-soft hover:bg-background transition-colors cursor-pointer disabled:opacity-50"
        >
          {refreshing ? 'Refreshing...' : 'Refresh Status'}
        </button>
      </div>

      {refreshError && (
        <div
          role="alert"
          className="rounded-2xl bg-error-container border border-outline-variant p-4 text-xs font-semibold text-on-error-container shadow-soft"
        >
          {refreshError}
        </div>
      )}

      {/* A. Booking Header */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant">
                Booking Reference
              </span>
              <span
                className={`px-3 py-0.5 rounded-full text-xs font-bold ${getBookingStatusBadgeClass(
                  booking.status
                )}`}
              >
                {booking.statusLabel}
              </span>
            </div>
            <h1 className="type-headline-small sm:type-headline-medium font-mono font-bold text-on-surface break-all">
              {booking.reference}
            </h1>
            <p className="type-body-medium text-on-surface-variant max-w-2xl">
              {booking.statusDescription}
            </p>
          </div>

          <div className="sm:text-right shrink-0 space-y-1">
            <span className="text-xs text-on-surface-variant block">Booking Total</span>
            <span className="text-2xl font-bold text-primary tabular-nums block">
              {booking.formattedTotal}
            </span>
            <span className="text-[11px] text-on-surface-variant block">
              Created {formatLagosDateTime(booking.createdAt)}
            </span>
            {booking.confirmedAt && (
              <span className="text-[11px] text-success font-semibold block">
                Confirmed {formatLagosDateTime(booking.confirmedAt)}
              </span>
            )}
          </div>
        </div>

        {booking.status === 'EXPIRED' && (
          <div className="rounded-xl bg-background border border-outline-variant p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <span className="text-on-surface-variant">
              This booking&apos;s capacity hold expired before verified payment, so payment is no longer open for this reference.
            </span>
            <Link
              href="/book"
              className="type-label-medium inline-flex items-center justify-center px-4 py-2 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 shrink-0"
            >
              Book New Dates
            </Link>
          </div>
        )}
      </section>

      {/* F. Eligible Pending Payment Action (Restrained White Bordered Notice Card) */}
      {isHoldCurrentlyActive && (
        <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-outline-variant">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold">
                  Awaiting Payment
                </span>
                <h2 className="type-title-medium font-bold text-on-surface">
                  Complete Pending Payment
                </h2>
              </div>
              <p className="text-xs text-on-surface-variant">
                Your capacity hold is active until{' '}
                {booking.holdExpiresAt ? formatLagosDateTime(booking.holdExpiresAt) : 'soon'}. Choose a Paystack test-mode payment method to complete checkout.
              </p>
            </div>
            <div className="bg-background border border-outline-variant rounded-xl px-4 py-2.5 text-center shrink-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant block">
                Hold Remaining
              </span>
              <span className="text-xl font-mono font-bold text-primary tabular-nums">
                {formatCountdown(remainingHoldSeconds)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setChannel('card')}
              className={`rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                channel === 'card'
                  ? 'bg-background border-primary ring-1 ring-primary text-on-surface shadow-soft'
                  : 'bg-surface-container-lowest border-outline-variant text-on-surface hover:bg-background'
              }`}
            >
              <span className="text-sm font-bold block">Card Payment</span>
              <span className="text-xs text-on-surface-variant block">
                Visa, Mastercard, Verve (Paystack test mode)
              </span>
            </button>

            <button
              type="button"
              onClick={() => setChannel('bank_transfer')}
              className={`rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                channel === 'bank_transfer'
                  ? 'bg-background border-primary ring-1 ring-primary text-on-surface shadow-soft'
                  : 'bg-surface-container-lowest border-outline-variant text-on-surface hover:bg-background'
              }`}
            >
              <span className="text-sm font-bold block">Bank Transfer</span>
              <span className="text-xs text-on-surface-variant block">
                Simulated Nigerian bank transfer
              </span>
            </button>
          </div>

          {paymentError && (
            <div
              role="alert"
              className="rounded-xl bg-error-container border border-outline-variant p-3.5 text-xs font-semibold text-on-error-container"
            >
              {paymentError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={initializingPayment || !isHoldCurrentlyActive}
              onClick={() => void handleRetryPayment()}
              className="type-label-large inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              {initializingPayment ? 'Opening Paystack Checkout...' : 'Pay / Retry Payment'}
            </button>
          </div>
        </section>
      )}

      {booking.status === 'PENDING_PAYMENT' && !isHoldCurrentlyActive && (
        <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 text-xs">
            <p className="font-bold text-error">Hold Window Elapsed</p>
            <p className="text-on-surface-variant">
              The 10-minute capacity hold for this booking has elapsed, so payment initialization is disabled. Please refresh or start a new booking.
            </p>
          </div>
          <Link
            href="/book"
            className="type-label-medium inline-flex items-center justify-center px-4 py-2 rounded-full bg-background border border-outline-variant text-on-surface hover:bg-surface-container shrink-0"
          >
            Book New Dates
          </Link>
        </section>
      )}

      {/* B, C, D Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-6">
          {/* B. Service and Schedule */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface pb-3 border-b border-outline-variant">
              Service &amp; Schedule
            </h2>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="bg-background border border-outline-variant rounded-xl p-3.5">
                <dt className="text-on-surface-variant font-medium">Service</dt>
                <dd className="text-sm font-bold text-on-surface mt-0.5">{booking.serviceLabel}</dd>
              </div>
              {booking.groomingPackage && (
                <div className="bg-background border border-outline-variant rounded-xl p-3.5">
                  <dt className="text-on-surface-variant font-medium">Grooming Package</dt>
                  <dd className="text-sm font-bold text-on-surface mt-0.5">
                    {booking.groomingPackage}
                  </dd>
                </div>
              )}
              <div className="bg-background border border-outline-variant rounded-xl p-3.5">
                <dt className="text-on-surface-variant font-medium">Booking Dates (Africa/Lagos)</dt>
                <dd className="text-sm font-bold text-on-surface mt-0.5">
                  {booking.startDate === booking.endDate
                    ? booking.startDate
                    : `${booking.startDate} to ${booking.endDate}`}
                </dd>
              </div>
              <div className="bg-background border border-outline-variant rounded-xl p-3.5">
                <dt className="text-on-surface-variant font-medium">Schedule &amp; Slot</dt>
                <dd className="text-sm font-bold text-on-surface mt-0.5">
                  {booking.slotCode
                    ? `${booking.slotCode} (90-minute slot)`
                    : booking.serviceType === 'DAYCARE'
                    ? '8:00 AM – 8:00 PM'
                    : '8:00 PM check-in – 8:00 AM check-out'}
                </dd>
              </div>
              <div className="bg-background border border-outline-variant rounded-xl p-3.5">
                <dt className="text-on-surface-variant font-medium">Quantity</dt>
                <dd className="text-sm font-bold text-on-surface mt-0.5">
                  {booking.quantity} {quantityUnitLabel}
                </dd>
              </div>
              <div className="bg-background border border-outline-variant rounded-xl p-3.5">
                <dt className="text-on-surface-variant font-medium">Location</dt>
                <dd className="text-sm font-bold text-on-surface mt-0.5">
                  Victoria Island, Lagos
                </dd>
              </div>
            </dl>
          </section>

          {/* E. Payment Attempts */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="space-y-1 pb-3 border-b border-outline-variant">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Payment Attempts ({booking.payments.length})
              </h2>
              <p className="type-body-small text-on-surface-variant">
                Every Paystack checkout attempt initiated for this booking is listed newest first.
              </p>
            </div>

            {booking.payments.length === 0 ? (
              <div className="bg-background border border-outline-variant rounded-xl p-5 text-xs text-on-surface-variant">
                No payment attempts have been initiated for this booking yet.
              </div>
            ) : (
              <div className="space-y-3">
                {booking.payments.map((payment) => (
                  <div
                    key={payment.id}
                    className={`rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      payment.status === 'SUCCEEDED'
                        ? 'bg-background border-primary text-on-surface'
                        : 'bg-background border-outline-variant text-on-surface'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-xs break-all">
                          {payment.reference}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${getPaymentStatusBadgeClass(
                            payment.status
                          )}`}
                        >
                          {payment.statusLabel}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface-variant text-[11px] font-medium">
                          {formatChannelLabel(payment.channel)}
                        </span>
                      </div>
                      <p className="text-xs text-on-surface-variant">
                        {payment.statusDescription}
                        {payment.gatewayResponse ? ` · ${payment.gatewayResponse}` : ''}
                      </p>
                      <div className="text-[11px] text-on-surface-variant flex flex-wrap gap-x-4 gap-y-0.5">
                        <span>Initiated: {formatLagosDateTime(payment.initiatedAt)}</span>
                        {payment.paidAt && (
                          <span>Paid: {formatLagosDateTime(payment.paidAt)}</span>
                        )}
                      </div>
                    </div>

                    <div className="sm:text-right shrink-0">
                      <div className={`text-base font-bold tabular-nums ${payment.status === 'SUCCEEDED' ? 'text-success' : 'text-on-surface'}`}>
                        {payment.formattedAmount}
                      </div>
                      <div className="text-[11px] text-on-surface-variant">{payment.currency}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Supporting Rail: Pet Snapshot & Price Breakdown */}
        <div className="xl:col-span-5 space-y-6">
          {/* C. Pet Information (Historical Snapshot) */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="space-y-1 pb-3 border-b border-outline-variant">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Pet Information (Booking Snapshot)
              </h2>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                Recorded when this booking was created. Later edits or archiving of your pet profile do not alter this snapshot.
              </p>
            </div>

            <dl className="divide-y divide-outline-variant text-xs">
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Pet Name</dt>
                <dd className="font-bold text-on-surface text-right">{booking.petNameSnapshot}</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Species</dt>
                <dd className="font-semibold text-on-surface text-right">
                  {booking.petSpeciesSnapshot === 'CAT' ? 'Cat' : 'Dog'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Recorded Weight</dt>
                <dd className="font-semibold text-on-surface text-right">
                  {booking.petWeightKgSnapshot !== null
                    ? `${booking.petWeightKgSnapshot} kg`
                    : 'Not recorded'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Recorded Size Tier</dt>
                <dd className="font-semibold text-on-surface text-right">
                  {booking.sizeTierSnapshot || 'Not applicable'}
                </dd>
              </div>
            </dl>
          </section>

          {/* D. Price Breakdown */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface pb-3 border-b border-outline-variant">
              Price Breakdown
            </h2>

            <dl className="divide-y divide-outline-variant text-xs">
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Unit Price</dt>
                <dd className="font-semibold text-on-surface tabular-nums">
                  {booking.formattedUnitPrice}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Quantity</dt>
                <dd className="font-semibold text-on-surface tabular-nums">
                  × {booking.quantity} ({quantityUnitLabel})
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium">Currency</dt>
                <dd className="font-semibold text-on-surface">{booking.currency}</dd>
              </div>
            </dl>
            <div className="bg-background border border-outline-variant rounded-xl px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="font-bold text-sm text-on-surface">Total</span>
              <span className="font-bold text-xl text-primary tabular-nums">{booking.formattedTotal}</span>
            </div>
            <p className="text-[11px] text-on-surface-variant">
              Calculated from active Good Pets pricing ({booking.formattedUnitPrice} × {booking.quantity} = {booking.formattedTotal}). No additional tax or fee applies.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
