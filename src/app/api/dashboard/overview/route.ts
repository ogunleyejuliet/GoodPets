import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { getCustomerDashboardOverview } from '@/lib/dashboard-server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/dashboard/overview
 * Customer-only authenticated overview endpoint strictly scoped to the verified session user ID.
 */
export async function GET() {
  try {
    const user = await requireUser();
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401 }
      );
    }

    if (user.role !== 'CUSTOMER') {
      return NextResponse.json(
        { success: false, error: 'Customer account required to access dashboard overview' },
        { status: 403 }
      );
    }

    const overview = await getCustomerDashboardOverview(user.id);
    if (!overview) {
      return NextResponse.json(
        { success: false, error: 'Customer profile not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      overview,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`GET /api/dashboard/overview - Error: ${errorMessage}`);
    return NextResponse.json(
      { success: false, error: 'Unable to load customer dashboard overview' },
      { status: 500 }
    );
  }
}
