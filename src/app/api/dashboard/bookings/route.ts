import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import {
  BOOKING_STATUS_VALUES,
  BookingScope,
  getCustomerBookingsList,
} from '@/lib/bookings-server';
import { BookingStatus } from '@prisma/client';

export const dynamic = 'force-dynamic';

const querySchema = z.object({
  scope: z.enum(['all', 'upcoming', 'past']).default('all'),
  status: z
    .union([
      z.literal('all'),
      z.enum(BOOKING_STATUS_VALUES as unknown as [BookingStatus, ...BookingStatus[]]),
    ])
    .default('all'),
  page: z.coerce.number().int().min(1, 'Page must be at least 1.').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be between 1 and 50.')
    .max(50, 'Limit cannot exceed 50.')
    .default(20),
});

/**
 * GET /api/dashboard/bookings
 * Customer-only endpoint returning upcoming and past bookings strictly scoped to the authenticated customer.
 */
export async function GET(request: NextRequest) {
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
        { success: false, error: 'Customer account required to view customer bookings.' },
        { status: 403 }
      );
    }

    const searchParams =
      request.nextUrl?.searchParams ?? new URL(request.url || 'http://localhost').searchParams;

    const rawQuery = {
      scope: searchParams.get('scope') || undefined,
      status: searchParams.get('status') || undefined,
      page: searchParams.get('page') || undefined,
      limit: searchParams.get('limit') || undefined,
    };

    const parsed = querySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || 'Invalid booking filter parameters.',
        },
        { status: 400 }
      );
    }

    const result = await getCustomerBookingsList(user.id, {
      scope: parsed.data.scope as BookingScope,
      status: parsed.data.status === 'all' ? null : (parsed.data.status as BookingStatus),
      page: parsed.data.page,
      limit: parsed.data.limit,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    console.error(`GET /api/dashboard/bookings - Error: ${msg}`);
    return NextResponse.json(
      { success: false, error: 'Unable to load bookings right now. Please try again later.' },
      { status: 500 }
    );
  }
}
