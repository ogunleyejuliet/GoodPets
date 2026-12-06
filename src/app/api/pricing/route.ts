import { NextResponse } from 'next/server';
import { getDatabasePricingCatalog } from '@/lib/pricing-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const catalog = await getDatabasePricingCatalog();
    return NextResponse.json({
      success: true,
      catalog,
    });
  } catch (error) {
    console.error('Error loading database pricing catalog:', error);
    return NextResponse.json(
      {
        success: false,
        available: false,
        error: 'Pricing catalog is currently unavailable.',
      },
      { status: 503 }
    );
  }
}
