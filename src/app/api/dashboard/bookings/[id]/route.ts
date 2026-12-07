import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { getCustomerBookingDetail } from '@/lib/bookings-server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/dashboard/bookings/[id]
 * Read-only customer booking detail lookup by internal booking ID or public reference (GP-...).
 * Strictly enforces customer ownership (returns 404 if not owned) and triggers no payment side effects.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Authentication required. Please sign in.' },
        { status: 401 }
      );
    }

    if (user.role !== 'CUSTOMER') {
      return NextResponse.json(
        { success: false, error: 'Customer account required to view booking details.' },
        { status: 403 }
      );
    }

    const rawId = typeof params?.id === 'string' ? params.id.trim() : '';
    if (!rawId || rawId.length > 64) {
      return NextResponse.json(
        { success: false, error: 'Valid booking identifier is required.' },
        { status: 400 }
      );
    }

    const booking = await getCustomerBookingDetail(user.id, rawId);
    if (!booking) {
      return NextResponse.json(
        { success: false, error: 'Booking not found.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      booking,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    console.error(`GET /api/dashboard/bookings/[id] - Error: ${msg}`);
    return NextResponse.json(
      { success: false, error: 'Unable to load booking details right now. Please try again later.' },
      { status: 500 }
    );
  }
}
