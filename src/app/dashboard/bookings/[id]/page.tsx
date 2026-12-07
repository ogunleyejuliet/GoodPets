import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getCustomerBookingDetail } from '@/lib/bookings-server';
import BookingDetailClient from './BookingDetailClient';

export const dynamic = 'force-dynamic';

export default async function DashboardBookingDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const user = await requireUser();
  if (!user) {
    const returnUrl = encodeURIComponent(`/dashboard/bookings/${params.id}`);
    redirect(`/auth?mode=login&returnUrl=${returnUrl}`);
  }

  if (user.role !== 'CUSTOMER') {
    return null;
  }

  const booking = await getCustomerBookingDetail(user.id, params.id);
  if (!booking) {
    return (
      <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-8 text-center shadow-soft space-y-4">
        <span className="inline-flex items-center justify-center px-3 py-1 rounded-full bg-surface-container border border-outline-variant text-xs font-mono font-bold text-on-surface-variant">
          404
        </span>
        <h1 className="type-headline-small font-bold text-on-surface">
          Booking Not Found
        </h1>
        <p className="type-body-medium text-on-surface-variant max-w-md mx-auto">
          We could not find a booking matching that reference under your account.
        </p>
        <div className="pt-1">
          <Link
            href="/dashboard/bookings"
            className="type-label-large inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105"
          >
            ← Back to My Bookings
          </Link>
        </div>
      </div>
    );
  }

  return <BookingDetailClient initialBooking={booking} />;
}
