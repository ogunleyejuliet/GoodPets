import { redirect } from 'next/navigation';
import { BookingStatus, PaymentStatus } from '@prisma/client';
import { requireUser } from '@/lib/auth';
import {
  BOOKING_STATUS_VALUES,
  BookingScope,
  CustomerBookingsListResult,
  CustomerPaymentHistoryResult,
  getCustomerBookingsList,
  getCustomerPaymentHistory,
  PAYMENT_STATUS_VALUES,
} from '@/lib/bookings-server';
import BookingsClient, { BookingsTab } from './BookingsClient';

export const dynamic = 'force-dynamic';

export default async function DashboardBookingsPage({
  searchParams,
}: {
  searchParams?: {
    tab?: string | string[];
    scope?: string | string[];
    status?: string | string[];
  };
}) {
  const user = await requireUser();
  if (!user) {
    redirect('/auth?mode=login&returnUrl=%2Fdashboard%2Fbookings');
  }

  if (user.role !== 'CUSTOMER') {
    return null;
  }

  const rawTab = Array.isArray(searchParams?.tab) ? searchParams?.tab[0] : searchParams?.tab;
  const rawScope = Array.isArray(searchParams?.scope)
    ? searchParams?.scope[0]
    : searchParams?.scope;
  const rawStatus = Array.isArray(searchParams?.status)
    ? searchParams?.status[0]
    : searchParams?.status;

  let initialTab: BookingsTab = 'all';
  if (rawTab === 'payments') {
    initialTab = 'payments';
  } else if (rawTab === 'upcoming' || rawScope === 'upcoming') {
    initialTab = 'upcoming';
  } else if (rawTab === 'past' || rawScope === 'past') {
    initialTab = 'past';
  }

  let initialStatus = 'all';
  if (rawStatus) {
    if (
      initialTab === 'payments' &&
      (PAYMENT_STATUS_VALUES as readonly string[]).includes(rawStatus)
    ) {
      initialStatus = rawStatus;
    } else if (
      initialTab !== 'payments' &&
      (BOOKING_STATUS_VALUES as readonly string[]).includes(rawStatus)
    ) {
      initialStatus = rawStatus;
    }
  }

  let initialBookingsData: CustomerBookingsListResult | null = null;
  let initialPaymentsData: CustomerPaymentHistoryResult | null = null;

  try {
    if (initialTab === 'payments') {
      initialPaymentsData = await getCustomerPaymentHistory(user.id, {
        status: initialStatus === 'all' ? null : (initialStatus as PaymentStatus),
        page: 1,
        limit: 20,
      });
    } else {
      initialBookingsData = await getCustomerBookingsList(user.id, {
        scope: initialTab as BookingScope,
        status: initialStatus === 'all' ? null : (initialStatus as BookingStatus),
        page: 1,
        limit: 20,
      });
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    console.error(`DashboardBookingsPage SSR preload error: ${msg}`);
  }

  return (
    <BookingsClient
      initialTab={initialTab}
      initialStatus={initialStatus}
      initialBookingsData={initialBookingsData}
      initialPaymentsData={initialPaymentsData}
    />
  );
}
