import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getCustomerDashboardOverview, CustomerBookingSummary } from '@/lib/dashboard-server';
import { GROOMING_SLOTS } from '@/lib/dates';

export const dynamic = 'force-dynamic';

function formatServiceLabel(booking: CustomerBookingSummary): string {
  if (booking.serviceType === 'GROOMING') {
    const pkg = booking.groomingPackage ? ` · ${booking.groomingPackage}` : '';
    return `Grooming${pkg}`;
  }
  if (booking.serviceType === 'DAYCARE') return 'Daycare';
  return 'Boarding';
}

function formatScheduleText(booking: CustomerBookingSummary): string {
  if (booking.serviceType === 'GROOMING') {
    const slotObj = GROOMING_SLOTS.find((s) => s.slotCode === booking.slotCode);
    return slotObj
      ? `${booking.startDate} · ${slotObj.label}`
      : `${booking.startDate}${booking.slotCode ? ` · ${booking.slotCode}` : ''}`;
  }
  if (booking.serviceType === 'DAYCARE') {
    return booking.startDate === booking.endDate
      ? `${booking.startDate} (1 day · 8 AM – 8 PM)`
      : `${booking.startDate} to ${booking.endDate} (${booking.quantity} days)`;
  }
  return `${booking.startDate} to ${booking.endDate} (${booking.quantity} night${
    booking.quantity === 1 ? '' : 's'
  })`;
}

function formatReadableDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'Africa/Lagos',
    });
  } catch {
    return iso.split('T')[0];
  }
}

function formatDateTimeLagos(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-NG', {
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

export default async function DashboardOverviewPage() {
  const user = await requireUser();
  if (!user) {
    redirect('/auth?mode=login&returnUrl=%2Fdashboard');
  }
  if (user.role !== 'CUSTOMER') {
    return null;
  }

  const overview = await getCustomerDashboardOverview(user.id);
  if (!overview) {
    redirect('/auth?mode=login&returnUrl=%2Fdashboard');
  }

  const displayName = overview.profile.name || overview.profile.email.split('@')[0];

  return (
    <div className="space-y-6">
      {/* Welcome Header */}
      <section className="bg-surface rounded-3xl border border-outline-variant p-6 sm:p-8 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-primary">
              Customer Overview
            </span>
            {overview.profile.customerId && (
              <span className="px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container text-xs font-mono font-bold">
                ID #{overview.profile.customerId}
              </span>
            )}
          </div>
          <h1 className="type-headline-medium sm:type-headline-large font-extrabold text-on-surface break-words">
            Welcome back, {displayName}
          </h1>
          <p className="type-body-medium text-on-surface-variant">
            View your registered pets, upcoming reservations, and booking statuses in one place.
          </p>
        </div>

        <Link
          href="/book"
          className="type-label-large shrink-0 inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all"
        >
          <span>Book a Service</span>
          <svg className="w-4 h-4 fill-none stroke-current stroke-2" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
          </svg>
        </Link>
      </section>

      {/* Summary Counts (Strictly derived from database records) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4" aria-label="Overview Summary">
        <div className="bg-surface rounded-2xl border border-outline-variant p-5 shadow-soft space-y-1">
          <span className="text-xs font-semibold text-on-surface-variant block">Customer ID</span>
          <span className="text-2xl font-mono font-extrabold text-primary block">
            {overview.profile.customerId ? `#${overview.profile.customerId}` : '—'}
          </span>
        </div>

        <div className="bg-surface rounded-2xl border border-outline-variant p-5 shadow-soft space-y-1">
          <span className="text-xs font-semibold text-on-surface-variant block">Registered Pets</span>
          <span className="text-2xl font-extrabold text-on-surface block">
            {overview.petsCount}
          </span>
        </div>

        <div className="bg-surface rounded-2xl border border-outline-variant p-5 shadow-soft space-y-1">
          <span className="text-xs font-semibold text-on-surface-variant block">
            Upcoming Confirmed
          </span>
          <span className="text-2xl font-extrabold text-success block">
            {overview.upcomingConfirmedBookings.length}
          </span>
        </div>

        <div className="bg-surface rounded-2xl border border-outline-variant p-5 shadow-soft space-y-1">
          <span className="text-xs font-semibold text-on-surface-variant block">Total Bookings</span>
          <span className="text-2xl font-extrabold text-on-surface block">
            {overview.totalBookingsCount}
          </span>
        </div>
      </section>

      {/* Bookings Requiring Attention (NEEDS_ATTENTION) */}
      {overview.needsAttentionBookings.length > 0 && (
        <section className="bg-warning-container/35 rounded-3xl border border-warning/40 p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="type-title-large font-bold text-on-surface">
                Bookings Requiring Attention
              </h2>
              <p className="type-body-small text-on-surface-variant mt-0.5">
                These bookings received payment after the capacity hold elapsed or require front desk manager follow-up. Our team at Victoria Island will contact you directly to coordinate available dates.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full bg-warning text-on-warning text-xs font-bold">
              {overview.needsAttentionBookings.length} Follow-Up
            </span>
          </div>

          <div className="space-y-3">
            {overview.needsAttentionBookings.map((booking) => (
              <div
                key={booking.id}
                className="bg-surface rounded-2xl border border-outline-variant p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-sm text-on-surface">
                      {booking.reference}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-warning-container text-on-warning-container text-[11px] font-bold">
                      NEEDS_ATTENTION
                    </span>
                  </div>
                  <div className="text-xs text-on-surface font-semibold">
                    {formatServiceLabel(booking)} · {booking.petNameSnapshot}
                  </div>
                  <div className="text-xs text-on-surface-variant">
                    {formatScheduleText(booking)}
                  </div>
                </div>
                <div className="sm:text-right shrink-0">
                  <div className="text-base font-extrabold text-on-surface">
                    {booking.formattedTotal}
                  </div>
                  {booking.latestPayment && (
                    <div className="text-[11px] text-on-surface-variant">
                      Payment: {booking.latestPayment.status}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Pending Payment Bookings (Read-Only in Phase 2) */}
      {overview.pendingPaymentBookings.length > 0 && (
        <section className="bg-surface rounded-3xl border border-outline-variant p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="type-title-large font-bold text-on-surface">
                Pending Payment Bookings
              </h2>
              <p className="type-body-small text-on-surface-variant mt-0.5">
                Bookings awaiting verified payment confirmation. Holds last 10 minutes before unconfirmed capacity is released.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full bg-surface-container text-on-surface text-xs font-bold">
              {overview.pendingPaymentBookings.length} Pending
            </span>
          </div>

          <div className="space-y-3">
            {overview.pendingPaymentBookings.map((booking) => (
              <div
                key={booking.id}
                className="bg-surface-container-low rounded-2xl border border-outline-variant p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-sm text-on-surface">
                      {booking.reference}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold">
                      PENDING_PAYMENT
                    </span>
                    {booking.holdExpiresAt && (
                      <span
                        className={`text-[11px] font-semibold ${
                          booking.isHoldActive ? 'text-primary' : 'text-error'
                        }`}
                      >
                        {booking.isHoldActive
                          ? `Hold active until ${formatDateTimeLagos(booking.holdExpiresAt)}`
                          : 'Hold window elapsed'}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-on-surface font-semibold">
                    {formatServiceLabel(booking)} · {booking.petNameSnapshot} (
                    {booking.petSpeciesSnapshot === 'CAT' ? 'Cat' : 'Dog'})
                  </div>
                  <div className="text-xs text-on-surface-variant">
                    {formatScheduleText(booking)}
                  </div>
                </div>
                <div className="sm:text-right shrink-0">
                  <div className="text-base font-extrabold text-primary">
                    {booking.formattedTotal}
                  </div>
                  <div className="text-[11px] text-on-surface-variant">
                    {booking.latestPayment
                      ? `Payment status: ${booking.latestPayment.status}${
                          booking.latestPayment.channel ? ` (${booking.latestPayment.channel})` : ''
                        }`
                      : 'Payment not yet initiated'}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Upcoming Confirmed Bookings */}
      <section className="bg-surface rounded-3xl border border-outline-variant p-6 shadow-soft space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="type-title-large font-bold text-on-surface">
              Upcoming Confirmed Bookings
            </h2>
            <p className="type-body-small text-on-surface-variant mt-0.5">
              Confirmed reservations scheduled for today ({overview.todayLagos}) or later in Lagos time.
            </p>
          </div>
          <Link
            href="/book"
            className="text-xs font-bold text-primary hover:underline shrink-0"
          >
            + New Booking
          </Link>
        </div>

        {overview.upcomingConfirmedBookings.length === 0 ? (
          <div className="bg-surface-container-low rounded-2xl border border-outline-variant p-6 text-center space-y-3">
            <p className="type-title-medium font-bold text-on-surface">
              {overview.totalBookingsCount === 0
                ? 'No bookings yet'
                : 'No upcoming confirmed bookings'}
            </p>
            <p className="type-body-small text-on-surface-variant max-w-md mx-auto">
              {overview.totalBookingsCount === 0
                ? 'Ready to book grooming, daycare, or overnight boarding for your pet? Check live availability and reserve your spot.'
                : 'You do not have any confirmed upcoming appointments or stays right now.'}
            </p>
            <div>
              <Link
                href="/book"
                className="type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 px-5 py-2.5 rounded-full shadow-soft transition-all"
              >
                Book a Service
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {overview.upcomingConfirmedBookings.map((booking) => (
              <div
                key={booking.id}
                className="bg-surface-container-low rounded-2xl border border-outline-variant p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-sm text-on-surface">
                      {booking.reference}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-success-container text-on-success-container text-[11px] font-bold">
                      CONFIRMED
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-on-surface">
                    {formatServiceLabel(booking)} · {booking.petNameSnapshot} (
                    {booking.petSpeciesSnapshot === 'CAT' ? 'Cat' : 'Dog'}
                    {booking.sizeTierSnapshot ? ` · ${booking.sizeTierSnapshot}` : ''})
                  </div>
                  <div className="text-xs text-on-surface-variant">
                    {formatScheduleText(booking)}
                  </div>
                </div>
                <div className="sm:text-right shrink-0">
                  <div className="text-base font-extrabold text-primary">
                    {booking.formattedTotal}
                  </div>
                  <div className="text-[11px] text-on-surface-variant">
                    Paid in full (NGN)
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Account Summary & Registered Pets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Account Summary */}
        <section className="bg-surface rounded-3xl border border-outline-variant p-6 shadow-soft space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="type-title-large font-bold text-on-surface">Account Summary</h2>
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface-variant">
              Profile editing coming soon
            </span>
          </div>

          <dl className="space-y-3 text-xs">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-on-surface-variant font-medium">Full Name</dt>
              <dd className="font-bold text-on-surface text-right">{displayName}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-on-surface-variant font-medium">Customer ID</dt>
              <dd className="font-mono font-bold text-primary text-right">
                {overview.profile.customerId ? `#${overview.profile.customerId}` : 'Not assigned'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-on-surface-variant font-medium">Email</dt>
              <dd className="font-semibold text-on-surface text-right break-all">
                {overview.profile.email}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-on-surface-variant font-medium">Phone Number</dt>
              <dd
                className={`text-right ${
                  overview.profile.phone
                    ? 'font-bold text-on-surface'
                    : 'font-semibold text-warning'
                }`}
              >
                {overview.profile.phone || 'Not added yet'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-on-surface-variant font-medium">Member Since</dt>
              <dd className="font-semibold text-on-surface text-right">
                {formatReadableDate(overview.profile.createdAt)}
              </dd>
            </div>
          </dl>
        </section>

        {/* Registered Pets Snapshot */}
        <section className="bg-surface rounded-3xl border border-outline-variant p-6 shadow-soft space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="type-title-large font-bold text-on-surface">
              Registered Pets ({overview.petsCount})
            </h2>
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface-variant">
              Read-only preview
            </span>
          </div>

          {overview.pets.length === 0 ? (
            <div className="bg-surface-container-low rounded-2xl border border-outline-variant p-5 text-center space-y-2">
              <p className="text-sm font-bold text-on-surface">No pets registered yet</p>
              <p className="text-xs text-on-surface-variant">
                You can add a pet profile during your next booking on{' '}
                <Link href="/book" className="font-bold text-primary hover:underline">
                  Book a Service
                </Link>
                .
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {overview.pets.map((pet) => (
                <div
                  key={pet.id}
                  className="bg-surface-container-low rounded-2xl border border-outline-variant p-3.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xl shrink-0" aria-hidden="true">
                      {pet.species === 'CAT' ? '🐱' : '🐕'}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-on-surface truncate">{pet.name}</div>
                      <div className="text-xs text-on-surface-variant truncate">
                        {pet.species === 'CAT' ? 'Cat' : 'Dog'}
                        {pet.breed ? ` · ${pet.breed}` : ''}
                        {pet.weightKg !== null ? ` · ${pet.weightKg} kg` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    {pet.sizeTier ? (
                      <span className="px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container text-[11px] font-bold">
                        {pet.sizeTier}
                      </span>
                    ) : pet.missingDogWeightForGrooming ? (
                      <span className="text-[11px] font-semibold text-warning">
                        Weight needed for grooming
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
