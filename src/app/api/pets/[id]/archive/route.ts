import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireUser, verifySameOrigin } from '@/lib/auth';
import { serializePetRecord } from '@/lib/validations/pet';
import {
  getClientIp,
  deriveRateLimitKey,
  reserveRateLimits,
  RateLimitClientIpError,
  RateLimitExceededError,
  RateLimitConfigError,
  RateLimitUnavailableError,
} from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

// POST /api/pets/[id]/archive
// Sets archivedAt on an owned pet without deleting the pet or affecting past bookings
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    if (!verifySameOrigin(request)) {
      return NextResponse.json(
        { success: false, error: 'Cross-origin requests are not permitted.' },
        { status: 403 }
      );
    }

    const user = await requireUser();
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Authentication required. Please sign in.' },
        { status: 401 }
      );
    }

    if (user.role !== 'CUSTOMER') {
      return NextResponse.json(
        { success: false, error: 'Customer account required to archive pets.' },
        { status: 403 }
      );
    }

    try {
      const clientIp = getClientIp(request);
      await reserveRateLimits([
        { key: deriveRateLimitKey('pet:user', user.id), limit: 30, windowSeconds: 3600 },
        { key: deriveRateLimitKey('pet:ip', clientIp), limit: 60, windowSeconds: 3600 },
      ]);
    } catch (rlError) {
      if (rlError instanceof RateLimitClientIpError) {
        return NextResponse.json({ success: false, error: rlError.message }, { status: 400 });
      }
      if (rlError instanceof RateLimitExceededError) {
        return NextResponse.json(
          { success: false, error: 'Too many pet updates. Please wait before trying again.' },
          { status: 429, headers: { 'Retry-After': String(rlError.retryAfterSeconds) } }
        );
      }
      if (rlError instanceof RateLimitConfigError || rlError instanceof RateLimitUnavailableError) {
        return NextResponse.json(
          { success: false, error: 'Service temporarily unavailable. Please try again shortly.' },
          { status: 503 }
        );
      }
      throw rlError;
    }

    const existing = await prisma.pet.findFirst({
      where: {
        id: params.id,
        ownerId: user.id,
      },
      include: {
        _count: {
          select: { bookings: true },
        },
      },
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Pet not found.' },
        { status: 404 }
      );
    }

    if (existing.archivedAt) {
      return NextResponse.json({
        success: true,
        pet: serializePetRecord(existing),
      });
    }

    const updated = await prisma.pet.update({
      where: { id: existing.id },
      data: { archivedAt: new Date() },
    });

    return NextResponse.json({
      success: true,
      pet: serializePetRecord(updated, Boolean(existing._count?.bookings && existing._count.bookings > 0)),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`POST /api/pets/[id]/archive - Error: ${errorMessage}`);
    return NextResponse.json(
      { success: false, error: 'Unable to archive pet right now. Please try again later.' },
      { status: 500 }
    );
  }
}
