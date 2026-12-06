import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { passwordResetRequestSchema } from '@/lib/validations/auth';
import {
  generateRawVerificationCode,
  createPasswordResetCodeRecord,
  hashPasswordResetCode,
} from '@/lib/tokens';
import { createPasswordResetOutboxRecord } from '@/lib/outbox';
import { inngest } from '@/inngest/client';
import { processOutboxPasswordResetEmail } from '@/inngest/functions/send-password-reset-email';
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

const GENERIC_RESET_REQUEST_MESSAGE =
  'If an active account exists for this email address, a 6-digit password reset code has been sent.';

/**
 * POST /api/auth/password-reset/request
 *
 * Initiates a password reset without revealing whether an email belongs to an account.
 * - Normalizes & validates email via Zod.
 * - Rate-limits by IP (10/hr) and normalized email (3/hr) prior to DB lookup.
 * - For eligible active accounts, creates a single-use 10-minute HMAC-SHA256 AuthToken
 *   (purpose: PASSWORD_RESET) and encrypted EmailOutbox record in one transaction.
 * - Dispatches email through Inngest with direct SMTP outbox fallback.
 * - Always returns the same HTTP 200 generic response for existing and nonexistent accounts.
 */
export async function POST(request: NextRequest) {
  const timestamp = new Date().toISOString();

  try {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid email address.' },
        { status: 400 }
      );
    }

    const parsed = passwordResetRequestSchema.safeParse(body);
    if (!parsed.success) {
      const firstError = parsed.error.issues[0]?.message || 'Please enter a valid email address.';
      return NextResponse.json(
        { success: false, error: firstError },
        { status: 400 }
      );
    }

    const normalizedEmail = parsed.data.email;

    // Enforce rate limits before user lookup so probing nonexistent emails is throttled identically
    try {
      const clientIp = getClientIp(request);
      const ipKey = deriveRateLimitKey('password_reset:ip', clientIp);
      const emailKey = deriveRateLimitKey('password_reset:email', normalizedEmail);
      await reserveRateLimits([
        { key: ipKey, limit: 10, windowSeconds: 3600 },
        { key: emailKey, limit: 3, windowSeconds: 3600 },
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
          `[${timestamp}] POST /api/auth/password-reset/request - Status: 429 - Rate limit exceeded`
        );
        return NextResponse.json(
          {
            success: false,
            error: 'Too many password reset requests. Please try again later.',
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

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        emailVerified: true,
        deletionRequestedAt: true,
        anonymizedAt: true,
      },
    });

    // Anti-enumeration: identical generic 200 response for nonexistent, unverified, or deactivated accounts
    if (
      !user ||
      !user.isActive ||
      user.deletionRequestedAt ||
      user.anonymizedAt ||
      (user.role === 'CUSTOMER' && !user.emailVerified)
    ) {
      hashPasswordResetCode('dummy-user-id', '123456');
      console.log(
        `[${timestamp}] POST /api/auth/password-reset/request - Status: 200 - Generic response returned (ineligible/absent account)`
      );
      return NextResponse.json(
        { success: true, message: GENERIC_RESET_REQUEST_MESSAGE },
        { status: 200 }
      );
    }

    const { outboxRecord } = await prisma.$transaction(async (tx) => {
      const generatedCode = generateRawVerificationCode();
      const authToken = await createPasswordResetCodeRecord(user.id, generatedCode, tx);
      const record = await createPasswordResetOutboxRecord(
        {
          userId: user.id,
          tokenId: authToken.id,
          toEmail: user.email,
          rawCode: generatedCode,
          name: user.name,
        },
        tx
      );
      return { outboxRecord: record };
    });

    console.log(
      `[${timestamp}] POST /api/auth/password-reset/request - Status: 200 - Password reset token created for user ID: ${user.id} - Outbox: PENDING`
    );

    try {
      await inngest.send({
        name: 'auth/password-reset.email.requested',
        data: {
          outboxId: outboxRecord.id,
          email: user.email,
          name: user.name || 'there',
        },
      });
    } catch (inngestErr: any) {
      console.warn(
        `[${timestamp}] POST /api/auth/password-reset/request - Inngest dispatch failed for outbox ID ${outboxRecord.id}, falling back to direct outbox processing:`,
        inngestErr?.message
      );
      try {
        await processOutboxPasswordResetEmail(outboxRecord.id, {
          name: user.name || 'there',
        });
      } catch (fallbackErr: any) {
        console.error(
          `[${timestamp}] POST /api/auth/password-reset/request - Direct outbox fallback encountered error for ID ${outboxRecord.id}:`,
          fallbackErr?.message
        );
      }
    }

    return NextResponse.json(
      { success: true, message: GENERIC_RESET_REQUEST_MESSAGE },
      { status: 200 }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(
      `[${timestamp}] POST /api/auth/password-reset/request - Status: 500 - Error: ${errorMessage}`
    );
    return NextResponse.json(
      {
        success: false,
        error: 'Unable to process your request at this time. Please try again later.',
      },
      { status: 500 }
    );
  }
}
