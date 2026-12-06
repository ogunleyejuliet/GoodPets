import { NextRequest, NextResponse } from 'next/server';
import { hash } from '@node-rs/argon2';
import prisma from '@/lib/prisma';
import { getSessionCookieOptions } from '@/lib/auth';
import { passwordResetCompleteSchema } from '@/lib/validations/auth';
import { isPasswordBreached, BreachedPasswordServiceError } from '@/lib/breached-password';
import {
  consumePasswordResetCodeAndResetPassword,
  TokenExpiredError,
  TokenReusedError,
  TokenInvalidError,
} from '@/lib/tokens';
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
 * POST /api/auth/password-reset/complete
 *
 * Verifies a single-use 6-digit password reset code and updates User.passwordHash
 * with Argon2id, globally revoking every active Session (across all tabs/devices)
 * inside the same database transaction.
 */
export async function POST(request: NextRequest) {
  const timestamp = new Date().toISOString();

  try {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, code: 'INVALID_INPUT', error: 'Invalid request payload.' },
        { status: 400 }
      );
    }

    const parsed = passwordResetCompleteSchema.safeParse(body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const firstError = parsed.error.issues[0]?.message || 'Validation failed.';
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: firstError,
          errors: fieldErrors,
        },
        { status: 400 }
      );
    }

    const { email, code, password } = parsed.data;

    // Rate-limit completion attempts per IP and email to block brute-force code guessing
    try {
      const clientIp = getClientIp(request);
      const ipKey = deriveRateLimitKey('password_reset_complete:ip', clientIp);
      const emailKey = deriveRateLimitKey('password_reset_complete:email', email);
      await reserveRateLimits([
        { key: ipKey, limit: 15, windowSeconds: 900 },
        { key: emailKey, limit: 5, windowSeconds: 900 },
      ]);
    } catch (rlError) {
      if (rlError instanceof RateLimitClientIpError) {
        return NextResponse.json(
          { success: false, code: 'BAD_REQUEST', error: rlError.message },
          { status: 400 }
        );
      }
      if (rlError instanceof RateLimitExceededError) {
        console.warn(
          `[${timestamp}] POST /api/auth/password-reset/complete - Status: 429 - Rate limit exceeded`
        );
        return NextResponse.json(
          {
            success: false,
            code: 'RATE_LIMITED',
            error: 'Too many password reset attempts. Please try again later.',
          },
          {
            status: 429,
            headers: { 'Retry-After': String(rlError.retryAfterSeconds) },
          }
        );
      }
      if (rlError instanceof RateLimitConfigError || rlError instanceof RateLimitUnavailableError) {
        return NextResponse.json(
          {
            success: false,
            code: 'SERVICE_UNAVAILABLE',
            error: 'Service temporarily unavailable. Please try again shortly.',
          },
          { status: 503 }
        );
      }
      throw rlError;
    }

    // Screen new password against known data breaches (same fail-closed policy as signup)
    try {
      const isBreached = await isPasswordBreached(password);
      if (isBreached) {
        return NextResponse.json(
          {
            success: false,
            code: 'BREACHED_PASSWORD',
            error:
              'This password has appeared in a known data breach. For your security, please choose a different password.',
          },
          { status: 400 }
        );
      }
    } catch (breachError) {
      if (breachError instanceof BreachedPasswordServiceError) {
        console.error(
          `[${timestamp}] POST /api/auth/password-reset/complete - Status: 503 - Breach screening unavailable: ${breachError.message}`
        );
        return NextResponse.json(
          {
            success: false,
            code: 'SERVICE_UNAVAILABLE',
            error: 'Password security screening is temporarily unavailable. Please try again shortly.',
          },
          { status: 503 }
        );
      }
      throw breachError;
    }

    // Hash new password using the exact Argon2id configuration used at signup
    const newPasswordHash = await hash(password, {
      memoryCost: 19456,
      timeCost: 2,
      outputLen: 32,
      parallelism: 1,
    });

    // Atomically consume reset code, update passwordHash, and revoke all user sessions in one tx
    const resetResult = await consumePasswordResetCodeAndResetPassword(
      {
        email,
        rawCode: code,
        newPasswordHash,
      },
      prisma
    );

    console.log(
      `[${timestamp}] POST /api/auth/password-reset/complete - Status: 200 - Password reset & global session revocation completed for user ID: ${resetResult.userId}`
    );

    // Clear cookie on the current response as well so no stale cookie remains in this browser
    const clearCookieOpts = getSessionCookieOptions(0);
    const response = NextResponse.json(
      {
        success: true,
        message:
          'Your password has been reset and all active sessions have been signed out. Please sign in with your new password.',
      },
      { status: 200 }
    );
    response.cookies.set(clearCookieOpts.name, '', clearCookieOpts);
    return response;
  } catch (error) {
    if (error instanceof TokenExpiredError) {
      return NextResponse.json(
        {
          success: false,
          code: 'CODE_EXPIRED',
          error:
            'This password reset code has expired. Codes are valid for 10 minutes. Please request a new code.',
        },
        { status: 410 }
      );
    }

    if (error instanceof TokenReusedError) {
      return NextResponse.json(
        {
          success: false,
          code: 'CODE_REUSED',
          error: 'This password reset code has already been used. Please request a new code.',
        },
        { status: 409 }
      );
    }

    if (error instanceof TokenInvalidError) {
      return NextResponse.json(
        {
          success: false,
          code: 'INVALID_CODE',
          error: 'Invalid or expired reset code. Please check your details and try again.',
        },
        { status: 400 }
      );
    }

    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(
      `[${timestamp}] POST /api/auth/password-reset/complete - Status: 500 - Error: ${errorMessage}`
    );
    return NextResponse.json(
      {
        success: false,
        code: 'SERVER_ERROR',
        error: 'Unable to reset your password at this time. Please try again later.',
      },
      { status: 500 }
    );
  }
}
