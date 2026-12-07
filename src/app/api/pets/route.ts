import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { requireUser, verifySameOrigin } from '@/lib/auth';
import {
  petCreateSchema,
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

// GET /api/pets
// Returns active pets by default (?includeArchived=true includes archived pets for the dashboard)
export async function GET(request: NextRequest) {
  const timestamp = new Date().toISOString();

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
        { success: false, error: 'Customer account required to view customer pets.' },
        { status: 403 }
      );
    }

    let includeArchived = false;
    if (request) {
      try {
        const searchParams =
          request.nextUrl?.searchParams ?? new URL(request.url || 'http://localhost').searchParams;
        includeArchived = searchParams.get('includeArchived') === 'true';
      } catch {
        includeArchived = false;
      }
    }

    const pets = await prisma.pet.findMany({
      where: includeArchived
        ? { ownerId: user.id }
        : { ownerId: user.id, archivedAt: null },
      include: {
        _count: {
          select: { bookings: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({
      success: true,
      pets: pets.map((pet) => serializePetRecord(pet)),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`[${timestamp}] GET /api/pets - Status: 500 - ${errorMessage}`);
    return NextResponse.json(
      { success: false, error: 'Failed to retrieve pets. Please try again later.' },
      { status: 500 }
    );
  }
}

// POST /api/pets
// Creates a new pet strictly under the authenticated customer's account
export async function POST(request: NextRequest) {
  const timestamp = new Date().toISOString();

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
        { success: false, error: 'Customer account required to register pets.' },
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
        { success: false, error: 'Protected pet ownership fields cannot be set in requests.' },
        { status: 400 }
      );
    }

    const parsed = petCreateSchema.safeParse(recordBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        {
          success: false,
          error: firstIssue?.message || 'Invalid pet details provided.',
        },
        { status: 400 }
      );
    }

    const { name, species, breed, weightKg, careNotes } = parsed.data;

    const pet = await prisma.pet.create({
      data: {
        ownerId: user.id,
        name,
        species,
        breed: breed ?? null,
        weightKg:
          weightKg !== undefined && weightKg !== null
            ? new Prisma.Decimal(weightKg)
            : null,
        careNotes: careNotes ?? null,
      },
    });

    console.log(`[${timestamp}] POST /api/pets - Status: 201 - PetID: ${pet.id} - Owner: ${user.id}`);

    return NextResponse.json(
      {
        success: true,
        pet: serializePetRecord(pet, false),
      },
      { status: 201 }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`[${timestamp}] POST /api/pets - Status: 500 - ${errorMessage}`);
    return NextResponse.json(
      { success: false, error: 'Failed to save pet profile. Please try again later.' },
      { status: 500 }
    );
  }
}
