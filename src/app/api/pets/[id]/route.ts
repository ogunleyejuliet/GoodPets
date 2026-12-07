import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { requireUser, verifySameOrigin } from '@/lib/auth';
import {
  petUpdateSchema,
  PROTECTED_PET_FIELDS,
  serializePetRecord,
} from '@/lib/validations/pet';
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

// GET /api/pets/[id]
// Returns a single pet record (active or archived), strictly isolated to the authenticated owner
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
        { success: false, error: 'Customer account required to view pet details.' },
        { status: 403 }
      );
    }

    const pet = await prisma.pet.findFirst({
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

    // PRD 11.2 & BR-032: Requests for another customer's record return 404
    if (!pet) {
      return NextResponse.json(
        { success: false, error: 'Pet not found.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      pet: serializePetRecord(pet),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`GET /api/pets/[id] - Error: ${errorMessage}`);
    return NextResponse.json(
      { success: false, error: 'Unable to load pet details. Please try again later.' },
      { status: 500 }
    );
  }
}

// PATCH /api/pets/[id]
// Updates allowed fields on an owned pet; prevents species change after bookings exist
export async function PATCH(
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
        { success: false, error: 'Customer account required to update pet details.' },
        { status: 403 }
      );
    }

    // Rate limit pet mutations
    try {
      const clientIp = getClientIp(request);
      await reserveRateLimits([
        { key: deriveRateLimitKey('pet:user', user.id), limit: 30, windowSeconds: 3600 },
        { key: deriveRateLimitKey('pet:ip', clientIp), limit: 60, windowSeconds: 3600 },
      ]);
    } catch (rlError) {
      if (rlError instanceof RateLimitClientIpError) {
        return NextResponse.json(
          { success: false, error: rlError.message },
          { status: 400 }
        );
      }
      if (rlError instanceof RateLimitExceededError) {
        return NextResponse.json(
          {
            success: false,
            error: 'Too many pet updates. Please wait before trying again.',
          },
          {
            status: 429,
            headers: { 'Retry-After': String(rlError.retryAfterSeconds) },
          }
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
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Pet not found.' },
        { status: 404 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: 'Request body must be a JSON object.' },
        { status: 400 }
      );
    }

    const recordBody = body as Record<string, unknown>;
    const protectedAttempt = PROTECTED_PET_FIELDS.find((field) => field in recordBody);
    if (protectedAttempt) {
      return NextResponse.json(
        {
          success: false,
          error: 'Protected pet ownership or archive fields cannot be modified directly.',
        },
        { status: 400 }
      );
    }

    const parsed = petUpdateSchema.safeParse(recordBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        {
          success: false,
          error: firstIssue?.message || 'Invalid pet update details supplied.',
        },
        { status: 400 }
      );
    }

    const bookingCount = await prisma.booking.count({
      where: { petId: existing.id },
    });

    if (
      parsed.data.species !== undefined &&
      parsed.data.species !== existing.species &&
      bookingCount > 0
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Species cannot be changed after this pet has existing bookings.',
          code: 'SPECIES_LOCKED_AFTER_BOOKING',
        },
        { status: 400 }
      );
    }

    const updateData: Prisma.PetUpdateInput = {};
    if (parsed.data.name !== undefined) {
      updateData.name = parsed.data.name;
    }
    if (parsed.data.species !== undefined) {
      updateData.species = parsed.data.species;
    }
    if (parsed.data.breed !== undefined) {
      updateData.breed = parsed.data.breed;
    }
    if (parsed.data.weightKg !== undefined) {
      updateData.weightKg =
        parsed.data.weightKg === null ? null : new Prisma.Decimal(parsed.data.weightKg);
    }
    if (parsed.data.careNotes !== undefined) {
      updateData.careNotes = parsed.data.careNotes;
    }

    const updated = await prisma.pet.update({
      where: { id: existing.id },
      data: updateData,
    });

    return NextResponse.json({
      success: true,
      pet: serializePetRecord(updated, bookingCount > 0),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`PATCH /api/pets/[id] - Error: ${errorMessage}`);
    return NextResponse.json(
      { success: false, error: 'Unable to update pet details. Please try again later.' },
      { status: 500 }
    );
  }
}
