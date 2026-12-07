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
      {/* Page Title & Welcome Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-1">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-primary">
              Customer Overview
            </span>
            {overview.profile.customerId && (
              <span className="sm:hidden inline-flex items-center px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container text-xs font-mono font-semibold">
                ID #{overview.profile.customerId}
              </span>
            )}
          </div>
          <h1 className="type-headline-small sm:type-headline-medium font-bold text-on-surface break-words">
            Welcome back, {displayName}
          </h1>
          <p className="type-body-medium text-on-surface-variant max-w-2xl">
            View your registered pets, upcoming reservations, and booking statuses in one place.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-surface text-xs font-medium text-on-surface-variant shadow-soft">
            <span className="w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />
            <span>Lagos · {overview.todayLagos}</span>
          </span>
          <Link
            href="/book"
            className="type-label-large sm:hidden inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-5 py-2.5 rounded-full shadow-soft transition-all"
          >
            <span>Book a Service</span>
          </Link>
        </div>
      </section>

      {/* Summary Counts (Strictly derived from database records) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4" aria-label="Overview Summary">
        <div className="bg-surface rounded-2xl p-4 sm:p-5 shadow-soft flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Customer ID</span>
            <span
              className="w-7 h-7 rounded-lg bg-primary-container text-on-primary-container flex items-center justify-center text-xs font-mono font-bold shrink-0"
              aria-hidden="true"
            >
              #
            </span>
          </div>
          <div>
            <span className="text-xl sm:text-2xl font-mono font-bold text-primary block tabular-nums">
              {overview.profile.customerId ? `#${overview.profile.customerId}` : '—'}
            </span>
            <span className="text-[11px] text-on-surface-variant opacity-80 block mt-0.5">
              Account reference
            </span>
          </div>
        </div>

        <div className="bg-surface rounded-2xl p-4 sm:p-5 shadow-soft flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Registered Pets</span>
            <span
              className="w-7 h-7 rounded-lg bg-surface-container text-on-surface-variant flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="w-3.5 h-3.5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                <circle cx="12" cy="14" r="4" />
                <circle cx="6.5" cy="9.5" r="1.5" />
                <circle cx="17.5" cy="9.5" r="1.5" />
                <circle cx="10" cy="6.5" r="1.5" />
                <circle cx="14" cy="6.5" r="1.5" />
              </svg>
            </span>
          </div>
          <div>
            <span className="text-xl sm:text-2xl font-bold text-on-surface block tabular-nums">
              {overview.petsCount}
            </span>
            <span className="text-[11px] text-on-surface-variant opacity-80 block mt-0.5">
              {overview.petsCount === 1 ? 'Pet profile' : 'Pet profiles'}
            </span>
          </div>
        </div>

        <div className="bg-surface rounded-2xl p-4 sm:p-5 shadow-soft flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">
              Upcoming Confirmed
            </span>
            <span
              className="w-7 h-7 rounded-lg bg-success-container text-on-success-container flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="w-3.5 h-3.5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </span>
          </div>
          <div>
            <span
              className={`text-xl sm:text-2xl font-bold block tabular-nums ${
                overview.upcomingConfirmedBookings.length > 0 ? 'text-success' : 'text-on-surface'
              }`}
            >
              {overview.upcomingConfirmedBookings.length}
            </span>
            <span className="text-[11px] text-on-surface-variant opacity-80 block mt-0.5">
              Active scheduled visits
            </span>
          </div>
        </div>

        <div className="bg-surface rounded-2xl p-4 sm:p-5 shadow-soft flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-on-surface-variant">Total Bookings</span>
            <span
              className="w-7 h-7 rounded-lg bg-surface-container text-on-surface-variant flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="w-3.5 h-3.5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
          </div>
          <div>
            <span className="text-xl sm:text-2xl font-bold text-on-surface block tabular-nums">
              {overview.totalBookingsCount}
            </span>
            <span className="text-[11px] text-on-surface-variant opacity-80 block mt-0.5">
              All-time visits
            </span>
          </div>
        </div>
      </section>

      {/* Priority Alerts: Needs Attention & Pending Payment */}
      {overview.needsAttentionBookings.length > 0 && (
        <section className="bg-warning-container rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-warning-container">
                Bookings Requiring Attention
              </h2>
              <p className="type-body-small text-on-warning-container opacity-90 max-w-3xl">
                These bookings received payment after the capacity hold elapsed or require front desk manager follow-up. Our team at Victoria Island will contact you directly to coordinate available dates.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full bg-warning text-on-warning text-xs font-bold shrink-0">
              {overview.needsAttentionBookings.length} Follow-Up
            </span>
          </div>

          <div className="space-y-3">
            {overview.needsAttentionBookings.map((booking) => (
              <Link
                key={booking.id}
                href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                className="bg-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-soft hover:bg-surface-container-low transition-colors"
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
                  <div className="text-base font-bold text-on-surface tabular-nums">
                    {booking.formattedTotal}
                  </div>
                  {booking.latestPayment && (
                    <div className="text-[11px] text-on-surface-variant">
                      Payment: {booking.latestPayment.status}
                    </div>
                  )}
                  <div className="text-[11px] font-semibold text-primary mt-0.5">
                    View Details →
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {overview.pendingPaymentBookings.length > 0 && (
        <section className="bg-surface rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Pending Payment Bookings
              </h2>
              <p className="type-body-small text-on-surface-variant max-w-3xl">
                Bookings awaiting verified payment confirmation. Holds last 10 minutes before unconfirmed capacity is released.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold shrink-0">
              {overview.pendingPaymentBookings.length} Pending
            </span>
          </div>

          <div className="space-y-3">
            {overview.pendingPaymentBookings.map((booking) => (
              <Link
                key={booking.id}
                href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                className="bg-surface-container-low rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 hover:bg-surface-container transition-colors"
              >
                <div className="space-y-1.5 min-w-0">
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
                  <div className="text-base font-bold text-primary tabular-nums">
                    {booking.formattedTotal}
                  </div>
                  <div className="text-[11px] text-on-surface-variant">
                    {booking.latestPayment
                      ? `Payment status: ${booking.latestPayment.status}${
                          booking.latestPayment.channel ? ` (${booking.latestPayment.channel})` : ''
                        }`
                      : 'Payment not yet initiated'}
                  </div>
                  <div className="text-[11px] font-semibold text-primary mt-0.5">
                    View Details →
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Main Content Workspace: Upcoming Bookings + Profile & Pets */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Primary Column: Upcoming Confirmed Bookings */}
        <section className="xl:col-span-7 bg-surface rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Upcoming Confirmed Bookings
              </h2>
              <p className="type-body-small text-on-surface-variant">
                Confirmed reservations scheduled for today ({overview.todayLagos}) or later in Lagos time.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link
                href="/dashboard/bookings"
                className="type-label-medium text-on-surface bg-surface-container-low hover:bg-surface-container px-3 py-1.5 rounded-full transition-colors"
              >
                View All Bookings
              </Link>
              <Link
                href="/book"
                className="type-label-medium text-primary hover:bg-primary-container hover:text-on-primary-container px-3 py-1.5 rounded-full transition-colors"
              >
                + New Booking
              </Link>
            </div>
          </div>

          {overview.upcomingConfirmedBookings.length === 0 ? (
            <div className="bg-surface-container-low rounded-xl p-7 sm:p-8 text-center space-y-3">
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
              <div className="pt-1">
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
                <Link
                  key={booking.id}
                  href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                  className="bg-surface-container-low rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 transition-colors hover:bg-surface-container"
                >
                  <div className="space-y-1.5 min-w-0">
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
                    <div className="text-base font-bold text-primary tabular-nums">
                      {booking.formattedTotal}
                    </div>
                    <div className="text-[11px] text-on-surface-variant">
                      Paid in full (NGN)
                    </div>
                    <div className="text-[11px] font-semibold text-primary mt-0.5">
                      View Details →
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Supporting Right Column: Account Summary & Registered Pets */}
        <div className="xl:col-span-5 space-y-6">
          {/* Account Summary */}
          <section className="bg-surface rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Account Summary
              </h2>
              <Link
                href="/dashboard/profile"
                className="text-xs font-semibold text-primary hover:underline shrink-0"
              >
                Edit Profile
              </Link>
            </div>

            <dl className="space-y-2 text-xs">
              <div className="bg-surface-container-low rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Full Name</dt>
                <dd className="font-semibold text-on-surface text-right">{displayName}</dd>
              </div>
              <div className="bg-surface-container-low rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Customer ID</dt>
                <dd className="font-mono font-semibold text-primary text-right">
                  {overview.profile.customerId ? `#${overview.profile.customerId}` : 'Not assigned'}
                </dd>
              </div>
              <div className="bg-surface-container-low rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Email</dt>
                <dd className="font-semibold text-on-surface text-right break-all min-w-0">
                  {overview.profile.email}
                </dd>
              </div>
              <div className="bg-surface-container-low rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Phone Number</dt>
                <dd
                  className={`text-right ${
                    overview.profile.phone
                      ? 'font-semibold text-on-surface'
                      : 'font-semibold text-warning'
                  }`}
                >
                  {overview.profile.phone || 'Not added yet'}
                </dd>
              </div>
              <div className="bg-surface-container-low rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Member Since</dt>
                <dd className="font-semibold text-on-surface text-right">
                  {formatReadableDate(overview.profile.createdAt)}
                </dd>
              </div>
            </dl>
          </section>

          {/* Registered Pets Snapshot */}
          <section className="bg-surface rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Registered Pets ({overview.petsCount})
              </h2>
              <Link
                href="/dashboard/pets"
                className="text-xs font-semibold text-primary hover:underline shrink-0"
              >
                Manage Pets
              </Link>
            </div>

            {overview.pets.length === 0 ? (
              <div className="bg-surface-container-low rounded-xl p-6 text-center space-y-2">
                <p className="text-sm font-bold text-on-surface">No pets registered yet</p>
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  Add a pet profile in{' '}
                  <Link href="/dashboard/pets" className="font-semibold text-primary hover:underline">
                    My Pets
                  </Link>{' '}
                  or during your next booking on{' '}
                  <Link href="/book" className="font-semibold text-primary hover:underline">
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
                    className="bg-surface-container-low rounded-xl p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-10 h-10 rounded-xl bg-surface shadow-soft flex items-center justify-center text-lg shrink-0"
                        aria-hidden="true"
                      >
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
                        <Link
                          href={`/dashboard/pets?edit=${encodeURIComponent(pet.id)}`}
                          className="text-[11px] font-semibold text-warning hover:underline"
                        >
                          Weight needed for grooming
                        </Link>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
