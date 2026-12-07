import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getCustomerDashboardOverview, CustomerBookingSummary } from '@/lib/dashboard-server';
import { GROOMING_SLOTS } from '@/lib/dates';

export const dynamic = 'force-dynamic';

function getLagosGreeting(): string {
  try {
    const hourStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      hour: 'numeric',
      hour12: false,
    }).format(new Date());
    const hour = Number.parseInt(hourStr, 10);
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  } catch {
    return 'Hello';
  }
}

function getServiceImageSrc(serviceType: CustomerBookingSummary['serviceType']): string {
  if (serviceType === 'GROOMING') return '/images/service-grooming.jpg';
  if (serviceType === 'DAYCARE') return '/images/service-daycare.jpg';
  return '/images/service-boarding.jpg';
}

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
  const firstName = displayName.trim().split(/\s+/)[0] || displayName;
  const greeting = getLagosGreeting();

  return (
    <div className="space-y-6">
      {/* Greeting Header (Single Primary CTA) */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h1 className="type-headline-small sm:type-headline-medium font-bold text-on-surface break-words">
            {greeting}, {firstName}
          </h1>
          <p className="type-body-medium text-on-surface-variant max-w-2xl">
            Welcome back, {displayName} — here&apos;s what&apos;s happening with your pets today ({overview.todayLagos}).
          </p>
        </div>

        <Link
          href="/book"
          className="type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-5 py-2.5 rounded-full shadow-soft hover:shadow-medium transition-all shrink-0"
        >
          <svg className="w-4 h-4 stroke-current stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="17" rx="2" />
            <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
          </svg>
          <span>Book a Service</span>
        </Link>
      </section>

      {/* 3-Card Summary Row */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4" aria-label="Overview Summary">
        <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 shadow-soft flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <span
              className="w-11 h-11 rounded-full bg-background border border-outline-variant text-primary flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
            <div className="min-w-0">
              <span className="text-2xl font-bold text-on-surface block tabular-nums leading-tight">
                {overview.upcomingConfirmedBookings.length}
              </span>
              <span className="text-xs font-semibold text-on-surface-variant block">
                Upcoming Bookings
              </span>
              <Link
                href="/dashboard/bookings?tab=upcoming"
                className="text-xs font-semibold text-primary hover:underline inline-block mt-1.5"
              >
                View Bookings →
              </Link>
            </div>
          </div>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 shadow-soft flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <span
              className="w-11 h-11 rounded-full bg-background border border-outline-variant text-primary flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                <circle cx="12" cy="14" r="4" />
                <circle cx="6.5" cy="9.5" r="1.5" />
                <circle cx="17.5" cy="9.5" r="1.5" />
                <circle cx="10" cy="6.5" r="1.5" />
                <circle cx="14" cy="6.5" r="1.5" />
              </svg>
            </span>
            <div className="min-w-0">
              <span className="text-2xl font-bold text-on-surface block tabular-nums leading-tight">
                {overview.petsCount}
              </span>
              <span className="text-xs font-semibold text-on-surface-variant block">
                Registered Pets
              </span>
              <Link
                href="/dashboard/pets"
                className="text-xs font-semibold text-primary hover:underline inline-block mt-1.5"
              >
                View My Pets →
              </Link>
            </div>
          </div>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 shadow-soft flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <span
              className="w-11 h-11 rounded-full bg-background border border-outline-variant text-primary flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                <circle cx="12" cy="8" r="4" />
                <path strokeLinecap="round" d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
              </svg>
            </span>
            <div className="min-w-0">
              <span className="text-2xl font-mono font-bold text-primary block tabular-nums leading-tight">
                {overview.profile.customerId ? `#${overview.profile.customerId}` : '—'}
              </span>
              <span className="text-xs font-semibold text-on-surface-variant block">
                Customer ID
              </span>
              <Link
                href="/dashboard/profile"
                className="text-xs font-semibold text-primary hover:underline inline-block mt-1.5"
              >
                Account Details →
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Priority Notices (Restrained White Bordered Cards) */}
      {overview.needsAttentionBookings.length > 0 && (
        <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <span
                className="w-8 h-8 rounded-full bg-warning-container text-on-warning-container flex items-center justify-center font-bold text-xs shrink-0 mt-0.5"
                aria-hidden="true"
              >
                !
              </span>
              <div className="space-y-1 min-w-0">
                <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                  Bookings Requiring Attention
                </h2>
                <p className="type-body-small text-on-surface-variant max-w-3xl">
                  These bookings received payment after the capacity hold elapsed or require front desk manager follow-up. Our team at Victoria Island will coordinate available dates.
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full bg-warning-container text-on-warning-container text-xs font-bold shrink-0">
              {overview.needsAttentionBookings.length} Follow-Up
            </span>
          </div>

          <div className="space-y-2.5">
            {overview.needsAttentionBookings.map((booking) => (
              <Link
                key={booking.id}
                href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                className="bg-background border border-outline-variant rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-surface-container transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-sm text-on-surface">
                      {booking.reference}
                    </span>
                    <span
                      data-status="NEEDS_ATTENTION"
                      className="px-2.5 py-0.5 rounded-full bg-warning-container text-on-warning-container text-[11px] font-bold"
                    >
                      Needs Attention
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
                  <div className="text-xs font-semibold text-primary mt-0.5">
                    View Details →
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {overview.pendingPaymentBookings.length > 0 && (
        <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <span
                className="w-8 h-8 rounded-full bg-secondary-container text-on-secondary-container flex items-center justify-center font-bold text-xs shrink-0 mt-0.5"
                aria-hidden="true"
              >
                ⏱
              </span>
              <div className="space-y-1 min-w-0">
                <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                  Pending Payment Bookings
                </h2>
                <p className="type-body-small text-on-surface-variant max-w-3xl">
                  Bookings awaiting verified payment confirmation. Holds last 10 minutes before unconfirmed capacity is released.
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold shrink-0">
              {overview.pendingPaymentBookings.length} Pending
            </span>
          </div>

          <div className="space-y-2.5">
            {overview.pendingPaymentBookings.map((booking) => (
              <Link
                key={booking.id}
                href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                className="bg-background border border-outline-variant rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 hover:bg-surface-container transition-colors"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-sm text-on-surface">
                      {booking.reference}
                    </span>
                    <span
                      data-status="PENDING_PAYMENT"
                      className="px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold"
                    >
                      Pending Payment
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
                <div className="sm:text-right shrink-0 flex sm:flex-col items-center sm:items-end justify-between gap-2">
                  <div>
                    <div className="text-base font-bold text-on-surface tabular-nums">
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
                  <span className="inline-flex items-center px-3.5 py-1.5 rounded-full bg-secondary text-on-secondary text-xs font-bold">
                    {booking.isHoldActive ? 'Complete Payment →' : 'View Details →'}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Main Content Grid: Upcoming Confirmed Bookings + Pets & Account */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Column: Upcoming Confirmed Bookings */}
        <section className="xl:col-span-7 bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-outline-variant">
            <div className="flex items-center gap-2.5 min-w-0">
              <svg className="w-5 h-5 stroke-primary stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Upcoming Booking
              </h2>
            </div>
            <Link
              href="/dashboard/bookings"
              className="type-label-medium text-primary hover:underline shrink-0"
            >
              View All Bookings →
            </Link>
          </div>

          {overview.upcomingConfirmedBookings.length === 0 ? (
            <div className="bg-background border border-outline-variant rounded-xl p-7 sm:p-8 text-center space-y-3">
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
                <div
                  key={booking.id}
                  className="bg-background border border-outline-variant rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-16 h-16 rounded-xl overflow-hidden border border-outline-variant bg-surface-container shrink-0">
                      <Image
                        src={getServiceImageSrc(booking.serviceType)}
                        alt={formatServiceLabel(booking)}
                        width={64}
                        height={64}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-sm text-on-surface">
                          {booking.reference}
                        </span>
                        <span
                          data-status="CONFIRMED"
                          className="px-2.5 py-0.5 rounded-full bg-success-container text-on-success-container text-[11px] font-bold"
                        >
                          Confirmed
                        </span>
                      </div>
                      <div className="text-sm font-bold text-on-surface">
                        {formatServiceLabel(booking)} · {booking.petNameSnapshot} (
                        {booking.petSpeciesSnapshot === 'CAT' ? 'Cat' : 'Dog'}
                        {booking.sizeTierSnapshot ? ` · ${booking.sizeTierSnapshot}` : ''})
                      </div>
                      <div className="text-xs text-on-surface-variant">
                        {formatScheduleText(booking)} · Victoria Island, Lagos
                      </div>
                    </div>
                  </div>

                  <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-outline-variant">
                    <div className="sm:text-right">
                      <div className="text-base font-bold text-primary tabular-nums">
                        {booking.formattedTotal}
                      </div>
                      <div className="text-[11px] text-on-surface-variant">
                        Paid in full (NGN)
                      </div>
                    </div>
                    <Link
                      href={`/dashboard/bookings/${encodeURIComponent(booking.reference)}`}
                      className="type-label-medium inline-flex items-center justify-center px-4 py-2 rounded-full bg-primary text-on-primary hover:brightness-105 shadow-soft transition-all shrink-0"
                    >
                      View Booking
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right Column: Your Pets & Account Summary */}
        <div className="xl:col-span-5 space-y-6">
          {/* Your Pets */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-outline-variant">
              <div className="flex items-center gap-2 min-w-0">
                <svg className="w-5 h-5 stroke-primary stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="14" r="4" />
                  <circle cx="6.5" cy="9.5" r="1.5" />
                  <circle cx="17.5" cy="9.5" r="1.5" />
                  <circle cx="10" cy="6.5" r="1.5" />
                  <circle cx="14" cy="6.5" r="1.5" />
                </svg>
                <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                  Your Pets ({overview.petsCount})
                </h2>
              </div>
              <Link
                href="/dashboard/pets"
                className="text-xs font-semibold text-primary hover:underline shrink-0"
              >
                Manage Pets →
              </Link>
            </div>

            {overview.pets.length === 0 ? (
              <div className="bg-background border border-outline-variant rounded-xl p-6 text-center space-y-2">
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
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2.5">
                {overview.pets.map((pet) => (
                  <div
                    key={pet.id}
                    className="bg-background border border-outline-variant rounded-xl p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-10 h-10 rounded-xl bg-surface-container-lowest border border-outline-variant flex items-center justify-center text-lg shrink-0"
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
                        <span className="px-2.5 py-0.5 rounded-full bg-surface-container text-primary border border-outline-variant text-[11px] font-bold">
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

            <Link
              href="/dashboard/pets"
              className="type-label-medium w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors"
            >
              + Add a Pet
            </Link>
          </section>

          {/* Account Summary */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-outline-variant">
              <div className="flex items-center gap-2 min-w-0">
                <svg className="w-5 h-5 stroke-primary stroke-2 fill-none shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="8" r="4" />
                  <path strokeLinecap="round" d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
                </svg>
                <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                  Account Details
                </h2>
              </div>
            </div>

            <dl className="divide-y divide-outline-variant text-xs">
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Full Name</dt>
                <dd className="font-semibold text-on-surface text-right">{displayName}</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Customer ID</dt>
                <dd className="font-mono font-semibold text-primary text-right">
                  {overview.profile.customerId ? `#${overview.profile.customerId}` : 'Not assigned'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Email Address</dt>
                <dd className="font-semibold text-on-surface text-right break-all min-w-0">
                  {overview.profile.email}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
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
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Member Since</dt>
                <dd className="font-semibold text-on-surface text-right">
                  {formatReadableDate(overview.profile.createdAt)}
                </dd>
              </div>
            </dl>

            <Link
              href="/dashboard/profile"
              className="type-label-medium w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors"
            >
              Update Profile
            </Link>
          </section>
        </div>
      </div>
    </div>
  );
}
