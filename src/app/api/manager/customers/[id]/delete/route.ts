import { NextRequest, NextResponse } from 'next/server';
import { requireUser, verifySameOrigin } from '@/lib/auth';
import {
  AccountDeletionError,
  requestAccountDeletion,
} from '@/lib/account-deletion';
import {
  managerCustomerDeletionSchema,
  PROTECTED_DELETION_REQUEST_FIELDS,
  sanitizeAuditReason,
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
 * POST /api/manager/customers/[id]/delete
 * Allows an authenticated, active MANAGER to lock and schedule a CUSTOMER account for deletion.
 * Staff (FRONT_DESK) and MANAGER target accounts are rejected with 403.
 */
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

    if (user.role !== 'MANAGER') {
      return NextResponse.json(
        { success: false, error: 'Manager authorization is required.' },
        { status: 403 }
      );
    }

    try {
      const clientIp = getClientIp(request);
      await reserveRateLimits([
        { key: deriveRateLimitKey('manager_deletion:user', user.id), limit: 20, windowSeconds: 3600 },
        { key: deriveRateLimitKey('manager_deletion:ip', clientIp), limit: 40, windowSeconds: 3600 },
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
            error: 'Too many manager deletion requests. Please wait before trying again.',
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

    const parsed = managerCustomerDeletionSchema.safeParse({
      targetUserId: params?.id,
      reason: recordBody.reason,
    });
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || 'Valid target customer and reason are required.',
        },
        { status: 400 }
      );
    }

    const sanitisedReason = sanitizeAuditReason(parsed.data.reason);
    const result = await requestAccountDeletion({
      targetUserId: parsed.data.targetUserId,
      actorId: user.id,
      actorRole: 'MANAGER',
      reason: sanitisedReason,
    });

    console.info(
      `POST /api/manager/customers/[id]/delete - Status: 200 - actorId=${user.id} targetUserId=${result.userId} alreadyRequested=${result.alreadyRequested}`
    );

    return NextResponse.json(
      {
        success: true,
        message: 'Customer account has been locked and scheduled for permanent deletion.',
        scheduledPurgeAt: result.scheduledPurgeAt,
        alreadyRequested: result.alreadyRequested,
      },
      { status: 200 }
    );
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
    console.error(`POST /api/manager/customers/[id]/delete - Error code=${code}`);
    return NextResponse.json(
      { success: false, error: 'Unable to process customer deletion right now.' },
      { status: 500 }
    );
  }
}
