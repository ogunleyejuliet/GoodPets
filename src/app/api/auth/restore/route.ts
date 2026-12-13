import { NextRequest, NextResponse } from 'next/server';
import {
  createUserSession,
  getSessionCookieOptions,
  verifySameOrigin,
} from '@/lib/auth';
import {
  AccountDeletionError,
  restoreAccountDeletion,
} from '@/lib/account-deletion';
import { customerAccountRestoreSchema } from '@/lib/validations/account-deletion';
import { getDeletionConfirmationCookieOptions } from '@/lib/deletion-confirmation';
import {
  decrementRateLimits,
  deriveRateLimitKey,
  getClientIp,
  RateLimitClientIpError,
  RateLimitConfigError,
  RateLimitExceededError,
  RateLimitUnavailableError,
  reserveRateLimits,
  type ReservedRateLimit,
} from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/restore
 * Cancels a pending account deletion during the 30-day grace period after verifying
 * the customer's email, 4-digit Customer ID and current password.
 */
export async function POST(request: NextRequest) {
  const timestamp = new Date().toISOString();

  try {
    if (!verifySameOrigin(request)) {
      return NextResponse.json(
        { success: false, error: 'Cross-origin requests are not permitted.' },
        { status: 403 }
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

    const parsed = customerAccountRestoreSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || 'Valid account credentials are required.',
        },
        { status: 400 }
      );
    }

    let reservations: ReservedRateLimit[] = [];
    try {
      const clientIp = getClientIp(request);
      reservations = await reserveRateLimits([
        {
          key: deriveRateLimitKey('account_restore:email', parsed.data.email),
          limit: 5,
          windowSeconds: 900,
        },
        {
          key: deriveRateLimitKey('account_restore:ip', clientIp),
          limit: 20,
          windowSeconds: 900,
        },
      ]);
    } catch (rlError) {
      if (rlError instanceof RateLimitClientIpError) {
        return NextResponse.json(
          { success: false, error: rlError.message },
          { status: 400 }
        );
      }
      if (rlError instanceof RateLimitExceededError) {
        console.warn(
          `[${timestamp}] POST /api/auth/restore - Status: 429 - Rate limit exceeded`
        );
        return NextResponse.json(
          {
            success: false,
            error: 'Too many account restoration attempts. Please try again later.',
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

    const result = await restoreAccountDeletion({
      email: parsed.data.email,
      customerId: parsed.data.customerId,
      currentPassword: parsed.data.currentPassword,
    });

    let signedIn = false;
    let sessionCookie: {
      name: string;
      value: string;
      options: ReturnType<typeof getSessionCookieOptions>;
    } | null = null;

    try {
      const createdSession = await createUserSession({
        id: result.userId,
        role: result.role,
        sessionVersion: result.sessionVersion,
      });
      const cookieOptions = getSessionCookieOptions(createdSession.maxAgeSeconds);
      signedIn = true;
      sessionCookie = {
        name: cookieOptions.name,
        value: createdSession.rawToken,
        options: cookieOptions,
      };
    } catch (sessionError) {
      console.error(
        `[${timestamp}] POST /api/auth/restore - Session creation failed after restoration for userId=${result.userId}: ${
          sessionError instanceof Error ? sessionError.message : 'Unknown error'
        }`
      );
    }

    if (signedIn) {
      try {
        await decrementRateLimits(reservations);
      } catch (cleanupError) {
        console.error(
          `[${timestamp}] POST /api/auth/restore - RateLimit cleanup failed after restoration for userId=${result.userId}: ${
            cleanupError instanceof Error ? cleanupError.message : 'Unknown error'
          }`
        );
      }
    }

    const response = NextResponse.json({
      success: true,
      signedIn,
      message: signedIn
        ? 'Your account has been restored and you are signed in.'
        : 'Your account has been restored. Please sign in.',
      restoredAt: result.restoredAt,
      user: {
        id: result.userId,
        customerId: result.customerId,
        name: result.name,
        email: result.email,
        role: result.role,
      },
    });

    if (sessionCookie) {
      response.cookies.set(sessionCookie.name, sessionCookie.value, sessionCookie.options);
    }

    // Restoration cancelled the deletion request, so the confirmation cookie must not
    // remain and show a stale account-locked message on later visits.
    const clearedConfirmationCookie = getDeletionConfirmationCookieOptions(0);
    response.cookies.set(clearedConfirmationCookie.name, '', clearedConfirmationCookie);

    console.info(
      `[${timestamp}] POST /api/auth/restore - Status: 200 - userId=${result.userId}`
    );
    return response;
  } catch (error) {
    if (error instanceof AccountDeletionError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
        },
        { status: error.statusCode }
      );
    }

    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || 'INTERNAL_ERROR')
        : 'INTERNAL_ERROR';
    console.error(`[${timestamp}] POST /api/auth/restore - Error code=${code}`);
    return NextResponse.json(
      { success: false, error: 'Unable to restore the account right now.' },
      { status: 500 }
    );
  }
}
