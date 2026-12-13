import { NextRequest, NextResponse } from 'next/server';
import {
  getSessionCookieOptions,
  requireUser,
  verifySameOrigin,
} from '@/lib/auth';
import {
  AccountDeletionError,
  requestAccountDeletion,
} from '@/lib/account-deletion';
import {
  getDeletionConfirmationCookieOptions,
  signDeletionConfirmation,
} from '@/lib/deletion-confirmation';
import {
  customerAccountDeletionSchema,
  PROTECTED_DELETION_REQUEST_FIELDS,
} from '@/lib/validations/account-deletion';
import {
  deriveRateLimitKey,
  getClientIp,
  RateLimitClientIpError,
  RateLimitConfigError,
  RateLimitExceededError,
  RateLimitUnavailableError,
  reserveRateLimits,
} from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/profile/delete
 * Allows an authenticated CUSTOMER to lock and schedule their own account for permanent deletion.
 */
export async function POST(request: NextRequest) {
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
        { success: false, error: 'Only customer accounts can request self-service deletion.' },
        { status: 403 }
      );
    }

    try {
      const clientIp = getClientIp(request);
      await reserveRateLimits([
        { key: deriveRateLimitKey('account_deletion:user', user.id), limit: 5, windowSeconds: 3600 },
        { key: deriveRateLimitKey('account_deletion:ip', clientIp), limit: 10, windowSeconds: 3600 },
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
            error: 'Too many account deletion requests. Please try again later.',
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
    const protectedAttempt = PROTECTED_DELETION_REQUEST_FIELDS.find(
      (field) => field in recordBody
    );
    if (protectedAttempt) {
      return NextResponse.json(
        { success: false, error: 'Invalid fields included in deletion request.' },
        { status: 400 }
      );
    }

    const parsed = customerAccountDeletionSchema.safeParse(recordBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || 'Invalid deletion confirmation details.',
        },
        { status: 400 }
      );
    }

    const result = await requestAccountDeletion({
      targetUserId: user.id,
      actorId: user.id,
      actorRole: 'CUSTOMER',
      currentPassword: parsed.data.currentPassword,
      confirmation: parsed.data.confirmation,
    });

    console.info(
      `POST /api/profile/delete - Status: 200 - Deletion scheduled for userId=${user.id}`
    );

    // Create the response first, then set cookies on it
    const response = NextResponse.json(
      {
        success: true,
        message: 'Your account has been locked and scheduled for permanent deletion.',
        scheduledPurgeAt: result.scheduledPurgeAt,
      },
      { status: 200 }
    );

    // Set a signed, HttpOnly confirmation cookie so the standalone confirmation page
    // can verify and display the service-returned purge date after the session is cleared.
    const confirmationValue = signDeletionConfirmation({
      scheduledPurgeAt: result.scheduledPurgeAt,
    });
    if (confirmationValue) {
      const confirmationCookieOptions = getDeletionConfirmationCookieOptions();
      response.cookies.set(
        confirmationCookieOptions.name,
        confirmationValue,
        confirmationCookieOptions
      );
    }

    const clearCookieOpts = getSessionCookieOptions(0);
    response.cookies.set(clearCookieOpts.name, '', clearCookieOpts);
    return response;
  } catch (error) {
    if (error instanceof AccountDeletionError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.statusCode }
      );
    }

    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || 'INTERNAL_ERROR')
        : 'INTERNAL_ERROR';
    console.error(`POST /api/profile/delete - Error code=${code}`);
    return NextResponse.json(
      { success: false, error: 'Unable to process account deletion right now.' },
      { status: 500 }
    );
  }
}
