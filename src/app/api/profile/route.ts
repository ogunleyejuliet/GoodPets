import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireUser, verifySameOrigin } from '@/lib/auth';
import {
  profileUpdateSchema,
  PROTECTED_PROFILE_FIELDS,
} from '@/lib/validations/profile';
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

/**
 * GET /api/profile
 * Returns the authenticated customer's safe profile fields.
 */
export async function GET() {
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
        { success: false, error: 'Customer account required to access profile settings.' },
        { status: 403 }
      );
    }

    const record = await prisma.user.findFirst({
      where: {
        id: user.id,
        role: 'CUSTOMER',
        isActive: true,
        deletionRequestedAt: null,
        anonymizedAt: null,
      },
      select: {
        id: true,
        customerId: true,
        name: true,
        email: true,
        phone: true,
        createdAt: true,
      },
    });

    if (!record) {
      return NextResponse.json(
        { success: false, error: 'Customer profile not found.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      profile: {
        id: record.id,
        customerId: record.customerId,
        name: record.name,
        email: record.email,
        phone: record.phone,
        createdAt: record.createdAt.toISOString(),
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    console.error(`GET /api/profile - Error: ${msg}`);
    return NextResponse.json(
      { success: false, error: 'Unable to load your profile right now.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/profile
 * Updates only the authenticated customer's name and normalized Nigerian phone number.
 */
export async function PATCH(request: NextRequest) {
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
        { success: false, error: 'Customer account required to update profile settings.' },
        { status: 403 }
      );
    }

    // Rate limit profile mutations
    try {
      const clientIp = getClientIp(request);
      await reserveRateLimits([
        { key: deriveRateLimitKey('profile:user', user.id), limit: 20, windowSeconds: 3600 },
        { key: deriveRateLimitKey('profile:ip', clientIp), limit: 40, windowSeconds: 3600 },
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
            error: 'Too many profile update requests. Please wait before trying again.',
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
    const protectedAttempt = PROTECTED_PROFILE_FIELDS.find((field) => field in recordBody);
    if (protectedAttempt) {
      return NextResponse.json(
        {
          success: false,
          error: 'Email, customer ID, role, and account settings cannot be modified.',
        },
        { status: 400 }
      );
    }

    const parsed = profileUpdateSchema.safeParse(recordBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] || 'form');
        if (!fieldErrors[key]) {
          fieldErrors[key] = issue.message;
        }
      }
      return NextResponse.json(
        {
          success: false,
          error: firstIssue?.message || 'Invalid profile details supplied.',
          fieldErrors,
        },
        { status: 400 }
      );
    }

    const updateData: { name: string; phone?: string | null } = {
      name: parsed.data.name,
    };
    if (parsed.data.phone !== undefined) {
      updateData.phone = parsed.data.phone;
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: updateData,
      select: {
        id: true,
        customerId: true,
        name: true,
        email: true,
        phone: true,
        createdAt: true,
      },
    });

    console.log(`PATCH /api/profile - Status: 200 - UserID: ${user.id}`);

    return NextResponse.json({
      success: true,
      profile: {
        id: updated.id,
        customerId: updated.customerId,
        name: updated.name,
        email: updated.email,
        phone: updated.phone,
        createdAt: updated.createdAt.toISOString(),
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    console.error(`PATCH /api/profile - Error: ${msg}`);
    return NextResponse.json(
      { success: false, error: 'Unable to save your profile changes right now.' },
      { status: 500 }
    );
  }
}
