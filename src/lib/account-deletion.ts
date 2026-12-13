import { verify } from '@node-rs/argon2';
import { Prisma } from '@prisma/client';
import type { Transporter } from 'nodemailer';
import prisma from '@/lib/prisma';
import { isUserAccountLocked, revokeAllUserSessions } from '@/lib/auth';
import {
  customerAccountDeletionSchema,
  customerAccountRestoreSchema,
  managerCustomerDeletionSchema,
  sanitizeAuditReason,
} from '@/lib/validations/account-deletion';
import { inngest } from '@/inngest/client';
import {
  ACCOUNT_DELETION_CONFIRMATION_EVENT,
  processAccountDeletionEmailLog,
} from '@/inngest/functions/send-account-deletion-email';
import {
  ANONYMISED_PERSON_NAME,
  ANONYMISED_PET_NAME,
  ANONYMISED_PHONE,
  ANONYMISED_SUPPORT_MESSAGE,
  anonymisedEmailFor,
} from '@/lib/privacy-redaction';
import { CLOSED_BOOKING_STATUSES, isActiveBooking } from '@/lib/retention';

export { ANONYMISED_PET_NAME };

export const ACCOUNT_DELETION_GRACE_DAYS = 30;
export const ACCOUNT_DELETION_GRACE_MS =
  ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000;
export const DEFAULT_PURGE_BATCH_SIZE = 25;
export const MAX_PURGE_BATCH_SIZE = 100;

export class AccountDeletionError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AccountDeletionError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Computes the UTC scheduled purge timestamp (exactly 30 days after deletion request).
 */
export function computeScheduledPurgeAt(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + ACCOUNT_DELETION_GRACE_MS);
}

export interface RequestAccountDeletionInput {
  targetUserId: string;
  actorId: string;
  actorRole: 'CUSTOMER' | 'MANAGER' | 'FRONT_DESK' | string;
  currentPassword?: string;
  confirmation?: string;
  reason?: string;
  now?: Date;
  db?: typeof prisma;
  inngestClient?: typeof inngest;
  transporter?: Transporter;
}

export interface RequestAccountDeletionResult {
  success: boolean;
  alreadyRequested: boolean;
  alreadyAnonymized: boolean;
  userId: string;
  deletionRequestedAt: string | null;
  scheduledPurgeAt: string | null;
  anonymizedAt: string | null;
  revokedSessions: boolean;
  invalidatedTokensCount: number;
  suppressedOutboxCount: number;
  releasedBookingsCount: number;
  releasedCapacityUnitsCount: number;
  emailLogId: string | null;
  emailDeliveryStatus: 'QUEUED' | 'SENT_FALLBACK' | 'FAILED_DEFERRED' | 'SKIPPED';
}

async function queryUserById(
  dbClient: any,
  userId: string,
  select: Record<string, boolean>
) {
  const query = { where: { id: userId }, select };
  if (typeof dbClient?.user?.findUnique === 'function') {
    return await dbClient.user.findUnique(query);
  }
  if (typeof dbClient?.user?.findFirst === 'function') {
    return await dbClient.user.findFirst(query);
  }
  return null;
}

async function queryUserByEmail(
  dbClient: any,
  email: string,
  select: Record<string, boolean>
) {
  const query = { where: { email }, select };
  if (typeof dbClient?.user?.findUnique === 'function') {
    return await dbClient.user.findUnique(query);
  }
  if (typeof dbClient?.user?.findFirst === 'function') {
    return await dbClient.user.findFirst(query);
  }
  return null;
}

/**
 * Central transactional service for initiating account deletion.
 *
 * Enforces:
 * - Self-service customer deletion (session-derived target, Argon2id password + DELETE phrase)
 * - Manager-initiated deletion of CUSTOMER accounts only (strictly blocks FRONT_DESK & MANAGER targets)
 * - Pessimistic User & pending Booking row locks (`FOR UPDATE`) to prevent race conditions/deadlocks
 * - Immediate account lock (`isActive = false`), 30-day UTC grace period (`scheduledPurgeAt`)
 * - Global session revocation (`revokeAllUserSessions`), AuthToken deletion, ordinary EmailOutbox removal
 * - Release of unpaid `PENDING_PAYMENT` capacity holds without touching `CONFIRMED` bookings or `Payment` rows
 * - Privacy-safe `AuditEvent` logging
 * - Idempotent behavior on repeated requests (no restoration, no grace extension)
 * - Post-commit dispatch of the final `ACCOUNT_DELETION_CONFIRMATION` email exception via `EmailLog` + Inngest
 */
export async function requestAccountDeletion(
  input: RequestAccountDeletionInput
): Promise<RequestAccountDeletionResult> {
  const db = input.db ?? prisma;
  const inngestClient = input.inngestClient ?? inngest;
  const targetUserId =
    typeof input.targetUserId === 'string' ? input.targetUserId.trim() : '';
  const actorId = typeof input.actorId === 'string' ? input.actorId.trim() : '';

  if (!targetUserId || !actorId) {
    throw new AccountDeletionError(400, 'INVALID_INPUT', 'Valid account identifiers are required.');
  }

  // 1. Role & input validation before opening any database lock
  let validatedPassword = '';
  let sanitizedManagerReason = '';

  if (input.actorRole === 'CUSTOMER') {
    if (actorId !== targetUserId) {
      throw new AccountDeletionError(
        403,
        'FORBIDDEN',
        'Customers can only request deletion of their own account.'
      );
    }
    const parsed = customerAccountDeletionSchema.safeParse({
      currentPassword: input.currentPassword,
      confirmation: input.confirmation,
    });
    if (!parsed.success) {
      throw new AccountDeletionError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid deletion confirmation details.'
      );
    }
    validatedPassword = parsed.data.currentPassword;
  } else if (input.actorRole === 'MANAGER') {
    const parsed = managerCustomerDeletionSchema.safeParse({
      targetUserId,
      reason: input.reason,
    });
    if (!parsed.success) {
      throw new AccountDeletionError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Valid target customer and reason are required.'
      );
    }
    const actor = await queryUserById(db, actorId, {
      id: true,
      role: true,
      isActive: true,
      deletionRequestedAt: true,
      anonymizedAt: true,
    });
    if (!actor || actor.role !== 'MANAGER' || isUserAccountLocked(actor)) {
      throw new AccountDeletionError(
        403,
        'FORBIDDEN',
        'Active manager authorization is required.'
      );
    }
    sanitizedManagerReason = sanitizeAuditReason(parsed.data.reason);
    if (sanitizedManagerReason.length < 3) {
      throw new AccountDeletionError(
        400,
        'VALIDATION_ERROR',
        'Please provide a descriptive deletion reason.'
      );
    }
  } else {
    throw new AccountDeletionError(
      403,
      'FORBIDDEN',
      'You are not authorized to initiate account deletion.'
    );
  }

  // 2. Verify target eligibility and Argon2id password OUTSIDE the transaction so row locks stay brief
  const preCheckUser = await queryUserById(db, targetUserId, {
    id: true,
    role: true,
    passwordHash: true,
  });

  if (!preCheckUser) {
    throw new AccountDeletionError(404, 'USER_NOT_FOUND', 'Customer account not found.');
  }

  if (preCheckUser.role !== 'CUSTOMER') {
    throw new AccountDeletionError(
      403,
      'PROTECTED_ROLE',
      'Staff and manager accounts cannot be deleted.'
    );
  }

  if (input.actorRole === 'CUSTOMER') {
    const isPasswordValid = preCheckUser.passwordHash
      ? await verify(preCheckUser.passwordHash, validatedPassword).catch(() => false)
      : false;

    if (!isPasswordValid) {
      throw new AccountDeletionError(
        403,
        'INVALID_PASSWORD',
        'Current password is incorrect.'
      );
    }
  }

  // 3. Atomic Database Transaction (Lock order: User -> pending Bookings -> CapacityUnits)
  const txOutcome = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    if (typeof (tx as any)?.$queryRaw === 'function') {
      await (tx as any).$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${targetUserId} FOR UPDATE`;
    }

    const targetUser = await queryUserById(tx, targetUserId, {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      deletionRequestedAt: true,
      scheduledPurgeAt: true,
      anonymizedAt: true,
      sessionVersion: true,
    });

    if (!targetUser) {
      throw new AccountDeletionError(404, 'USER_NOT_FOUND', 'Customer account not found.');
    }

    if (targetUser.role !== 'CUSTOMER') {
      throw new AccountDeletionError(
        403,
        'PROTECTED_ROLE',
        'Staff and manager accounts cannot be deleted.'
      );
    }

    // Idempotency guard: already anonymized accounts cannot be re-requested or modified
    if (targetUser.anonymizedAt != null) {
      return {
        result: {
          success: true,
          alreadyRequested: true,
          alreadyAnonymized: true,
          userId: targetUser.id,
          deletionRequestedAt: targetUser.deletionRequestedAt
            ? new Date(targetUser.deletionRequestedAt).toISOString()
            : null,
          scheduledPurgeAt: targetUser.scheduledPurgeAt
            ? new Date(targetUser.scheduledPurgeAt).toISOString()
            : null,
          anonymizedAt: new Date(targetUser.anonymizedAt).toISOString(),
          revokedSessions: false,
          invalidatedTokensCount: 0,
          suppressedOutboxCount: 0,
          releasedBookingsCount: 0,
          releasedCapacityUnitsCount: 0,
          emailLogId: null,
          emailDeliveryStatus: 'SKIPPED' as const,
        },
        emailDispatchPayload: null,
      };
    }

    // Idempotency guard: account deletion already requested — preserve original 30-day window & ensure clean locks
    if (targetUser.deletionRequestedAt != null) {
      if (targetUser.isActive) {
        await tx.user.update({
          where: { id: targetUser.id },
          data: { isActive: false },
        });
      }
      // Clean up any stray sessions without unnecessarily incrementing sessionVersion on repeat calls
      const straySessions = await tx.session.deleteMany({ where: { userId: targetUser.id } });
      const strayTokens = await tx.authToken.deleteMany({ where: { userId: targetUser.id } });
      const strayOutbox = await tx.emailOutbox.deleteMany({
        where: {
          userId: targetUser.id,
          status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
        },
      });

      return {
        result: {
          success: true,
          alreadyRequested: true,
          alreadyAnonymized: false,
          userId: targetUser.id,
          deletionRequestedAt: new Date(targetUser.deletionRequestedAt).toISOString(),
          scheduledPurgeAt: targetUser.scheduledPurgeAt
            ? new Date(targetUser.scheduledPurgeAt).toISOString()
            : null,
          anonymizedAt: null,
          revokedSessions: straySessions.count > 0,
          invalidatedTokensCount: strayTokens.count,
          suppressedOutboxCount: strayOutbox.count,
          releasedBookingsCount: 0,
          releasedCapacityUnitsCount: 0,
          emailLogId: null,
          emailDeliveryStatus: 'SKIPPED' as const,
        },
        emailDispatchPayload: null,
      };
    }

    const requestTime = input.now ?? new Date();
    const scheduledPurgeAt = computeScheduledPurgeAt(requestTime);

    // 3a. Lock user account & record soft-deletion grace timestamps
    await tx.user.update({
      where: { id: targetUser.id },
      data: {
        isActive: false,
        deletionRequestedAt: requestTime,
        scheduledPurgeAt,
      },
    });

    // 3b. Immediately revoke all sessions, authentication tokens, and queued ordinary outbox messages
    await revokeAllUserSessions(targetUser.id, tx);

    const invalidatedTokens = await tx.authToken.deleteMany({
      where: { userId: targetUser.id },
    });

    const suppressedOutbox = await tx.emailOutbox.deleteMany({
      where: {
        userId: targetUser.id,
        status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
      },
    });

    // 3c. Release unpaid PENDING_PAYMENT capacity holds deterministically; preserve CONFIRMED & Payments
    if (typeof (tx as any)?.$queryRaw === 'function') {
      await (tx as any).$queryRaw`
        SELECT "id" FROM "Booking"
        WHERE "customerId" = ${targetUser.id} AND "status" = 'PENDING_PAYMENT'
        ORDER BY "id" ASC
        FOR UPDATE
      `;
    }

    const pendingBookings = await tx.booking.findMany({
      where: {
        customerId: targetUser.id,
        status: 'PENDING_PAYMENT',
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        units: {
          where: { releasedAt: null },
          select: {
            id: true,
            capacityUnitId: true,
          },
        },
      },
    });

    let releasedBookingsCount = 0;
    let releasedCapacityUnitsCount = 0;

    if (pendingBookings.length > 0) {
      const bookingIds = pendingBookings.map((b) => b.id);
      const releaseDeltas = new Map<string, number>();

      for (const booking of pendingBookings) {
        for (const unit of booking.units) {
          if (typeof (tx as any)?.bookingUnit?.updateMany === 'function') {
            const unitClaim = await tx.bookingUnit.updateMany({
              where: { id: unit.id, releasedAt: null },
              data: { releasedAt: requestTime },
            });
            if (unitClaim.count > 0) {
              releaseDeltas.set(
                unit.capacityUnitId,
                (releaseDeltas.get(unit.capacityUnitId) ?? 0) + 1
              );
              releasedCapacityUnitsCount += 1;
            }
          } else {
            await tx.bookingUnit.update({
              where: { id: unit.id },
              data: { releasedAt: requestTime },
            });
            releaseDeltas.set(
              unit.capacityUnitId,
              (releaseDeltas.get(unit.capacityUnitId) ?? 0) + 1
            );
            releasedCapacityUnitsCount += 1;
          }
        }
      }

      // Update CapacityUnits in sorted ID order to prevent lock-order deadlocks
      const sortedCapacityUnitIds = Array.from(releaseDeltas.keys()).sort();
      for (const capacityUnitId of sortedCapacityUnitIds) {
        const dec = releaseDeltas.get(capacityUnitId) ?? 0;
        if (dec <= 0) continue;

        if (typeof (tx as any)?.$executeRaw === 'function') {
          await (tx as any).$executeRaw`
            UPDATE "CapacityUnit"
            SET "reserved" = GREATEST(0, "reserved" - ${dec})
            WHERE "id" = ${capacityUnitId}
          `;
        } else if (typeof (tx as any)?.capacityUnit?.update === 'function') {
          await (tx as any).capacityUnit.update({
            where: { id: capacityUnitId },
            data: { reserved: { decrement: dec } },
          });
        }
      }

      const expiredResult = await tx.booking.updateMany({
        where: {
          id: { in: bookingIds },
          status: 'PENDING_PAYMENT',
        },
        data: { status: 'EXPIRED' },
      });
      releasedBookingsCount = expiredResult.count;
    }

    // 3d. Write privacy-safe AuditEvent (no email, phone, name, or password details)
    await tx.auditEvent.create({
      data: {
        actorId,
        actorRole: input.actorRole === 'MANAGER' ? 'MANAGER' : 'CUSTOMER',
        action: 'ACCOUNT_DELETION_REQUESTED',
        entityType: 'User',
        entityId: targetUser.id,
        before: {
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
        },
        after: {
          isActive: false,
          deletionRequestedAt: requestTime.toISOString(),
          scheduledPurgeAt: scheduledPurgeAt.toISOString(),
          releasedBookingsCount,
          releasedCapacityUnitsCount,
        },
        note:
          input.actorRole === 'MANAGER'
            ? sanitizedManagerReason
            : 'Customer self-service account deletion requested',
      },
    });

    // 3e. Persist EmailLog record for the approved final deletion-confirmation exception
    const dedupeKey = `account-deletion-confirmation:${targetUser.id}:${requestTime.toISOString()}`;
    const emailLog = await tx.emailLog.create({
      data: {
        dedupeKey,
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: targetUser.email,
        userId: targetUser.id,
        bookingId: null,
        status: 'PENDING',
        attempts: 0,
      },
    });

    return {
      result: {
        success: true,
        alreadyRequested: false,
        alreadyAnonymized: false,
        userId: targetUser.id,
        deletionRequestedAt: requestTime.toISOString(),
        scheduledPurgeAt: scheduledPurgeAt.toISOString(),
        anonymizedAt: null,
        revokedSessions: true,
        invalidatedTokensCount: invalidatedTokens.count,
        suppressedOutboxCount: suppressedOutbox.count,
        releasedBookingsCount,
        releasedCapacityUnitsCount,
        emailLogId: emailLog.id,
        emailDeliveryStatus: 'QUEUED' as const,
      },
      emailDispatchPayload: {
        emailLogId: emailLog.id,
        userId: targetUser.id,
        name: targetUser.name || null,
        deletionRequestedAt: requestTime.toISOString(),
        scheduledPurgeAt: scheduledPurgeAt.toISOString(),
      },
    };
  });

  // 4. Post-commit dispatch of the final deletion confirmation email via dedicated Inngest worker (outside tx)
  if (!txOutcome.emailDispatchPayload) {
    return txOutcome.result;
  }

  let emailDeliveryStatus: RequestAccountDeletionResult['emailDeliveryStatus'] = 'QUEUED';
  const payload = txOutcome.emailDispatchPayload;

  try {
    await inngestClient.send({
      name: ACCOUNT_DELETION_CONFIRMATION_EVENT,
      data: payload,
    });
  } catch (inngestErr: any) {
    console.warn(
      `[account-deletion] Inngest dispatch failed for EmailLog ${payload.emailLogId}; falling back to direct send:`,
      inngestErr?.message || 'Unknown error'
    );
    try {
      const fallbackRes = await processAccountDeletionEmailLog(payload.emailLogId, {
        name: payload.name,
        deletionRequestedAt: payload.deletionRequestedAt,
        scheduledPurgeAt: payload.scheduledPurgeAt,
        transporter: input.transporter,
        db,
      });
      emailDeliveryStatus = fallbackRes.success ? 'SENT_FALLBACK' : 'FAILED_DEFERRED';
    } catch (fallbackErr: any) {
      console.error(
        `[account-deletion] Fallback delivery failed for EmailLog ${payload.emailLogId}:`,
        fallbackErr?.message || 'Unknown error'
      );
      emailDeliveryStatus = 'FAILED_DEFERRED';
    }
  }

  return {
    ...txOutcome.result,
    emailDeliveryStatus,
  };
}

export interface RestoreAccountDeletionInput {
  email: string;
  customerId: string;
  currentPassword: string;
  now?: Date;
  db?: typeof prisma;
}

export interface RestoreAccountDeletionResult {
  success: true;
  userId: string;
  email: string;
  customerId: string;
  name: string | null;
  role: string;
  sessionVersion: number;
  restoredAt: string;
  cancelledDeletionRequestedAt: string;
  cancelledScheduledPurgeAt: string;
  auditEventId: string;
}

/**
 * Cancels a pending account deletion during its grace period.
 *
 * Identity is proven with the same email, 4-digit Customer ID and Argon2id password used
 * for sign-in. The restoration transaction locks the User row, then conditionally clears
 * the deletion timestamps only while `scheduledPurgeAt > now` and `anonymizedAt IS NULL`.
 * Purge uses the same User row lock and atomically claims `anonymizedAt`, so restoration and
 * permanent purge cannot both succeed for one account.
 */
export async function restoreAccountDeletion(
  input: RestoreAccountDeletionInput
): Promise<RestoreAccountDeletionResult> {
  const db = input.db ?? prisma;
  const parsed = customerAccountRestoreSchema.safeParse({
    email: input.email,
    customerId: input.customerId,
    currentPassword: input.currentPassword,
  });

  if (!parsed.success) {
    throw new AccountDeletionError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || 'Valid account credentials are required.'
    );
  }

  const { email, customerId, currentPassword } = parsed.data;
  const preCheckUser = await queryUserByEmail(db, email, {
    id: true,
    role: true,
    customerId: true,
    passwordHash: true,
    anonymizedAt: true,
  });

  if (
    !preCheckUser ||
    preCheckUser.role !== 'CUSTOMER' ||
    !preCheckUser.passwordHash ||
    preCheckUser.customerId !== customerId
  ) {
    if (preCheckUser?.passwordHash) {
      await verify(preCheckUser.passwordHash, currentPassword).catch(() => false);
    }
    throw new AccountDeletionError(
      401,
      'INVALID_CREDENTIALS',
      'Invalid email, Customer ID, or password.'
    );
  }

  const passwordValid = await verify(preCheckUser.passwordHash, currentPassword).catch(
    () => false
  );
  if (!passwordValid) {
    throw new AccountDeletionError(
      401,
      'INVALID_CREDENTIALS',
      'Invalid email, Customer ID, or password.'
    );
  }

  if (preCheckUser.anonymizedAt != null) {
    throw new AccountDeletionError(
      409,
      'ACCOUNT_ALREADY_PURGED',
      'This account has already completed permanent deletion and cannot be restored.'
    );
  }

  return await db.$transaction(async (tx: Prisma.TransactionClient) => {
    if (typeof (tx as any)?.$queryRaw === 'function') {
      await (tx as any).$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${preCheckUser.id} FOR UPDATE`;
    }

    const user = await queryUserById(tx, preCheckUser.id, {
      id: true,
      email: true,
      customerId: true,
      name: true,
      role: true,
      passwordHash: true,
      isActive: true,
      deletionRequestedAt: true,
      scheduledPurgeAt: true,
      anonymizedAt: true,
      sessionVersion: true,
    });

    if (
      !user ||
      user.role !== 'CUSTOMER' ||
      user.customerId !== customerId ||
      user.passwordHash !== preCheckUser.passwordHash
    ) {
      throw new AccountDeletionError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid email, Customer ID, or password.'
      );
    }

    if (user.anonymizedAt != null) {
      throw new AccountDeletionError(
        409,
        'ACCOUNT_ALREADY_PURGED',
        'This account has already completed permanent deletion and cannot be restored.'
      );
    }

    if (user.deletionRequestedAt == null || user.scheduledPurgeAt == null) {
      throw new AccountDeletionError(
        409,
        'NO_PENDING_DELETION',
        'This account does not have a pending deletion request to cancel.'
      );
    }

    const restoreTime = input.now ?? new Date();
    if (new Date(user.scheduledPurgeAt).getTime() <= restoreTime.getTime()) {
      throw new AccountDeletionError(
        410,
        'GRACE_PERIOD_EXPIRED',
        'The deletion grace period has ended. This account can no longer be restored.'
      );
    }

    const restoreClaim = await tx.user.updateMany({
      where: {
        id: user.id,
        role: 'CUSTOMER',
        deletionRequestedAt: { not: null },
        scheduledPurgeAt: { gt: restoreTime },
        anonymizedAt: null,
      },
      data: {
        isActive: true,
        deletionRequestedAt: null,
        scheduledPurgeAt: null,
        sessionVersion: { increment: 1 },
      },
    });

    if (restoreClaim.count === 0) {
      throw new AccountDeletionError(
        409,
        'RESTORE_CONFLICT',
        'The account changed while restoring. Please try again.'
      );
    }

    const originalDeletionRequestedAt = new Date(user.deletionRequestedAt);
    const originalScheduledPurgeAt = new Date(user.scheduledPurgeAt);

    const auditEvent = await tx.auditEvent.create({
      data: {
        actorId: user.id,
        actorRole: 'CUSTOMER',
        action: 'ACCOUNT_DELETION_CANCELLED',
        entityType: 'User',
        entityId: user.id,
        before: {
          isActive: false,
          deletionRequestedAt: originalDeletionRequestedAt.toISOString(),
          scheduledPurgeAt: originalScheduledPurgeAt.toISOString(),
        },
        after: {
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
        },
        note: 'Customer cancelled pending account deletion during the grace period',
      },
    });

    return {
      success: true as const,
      userId: user.id,
      email: user.email,
      customerId: user.customerId,
      name: user.name ?? null,
      role: user.role,
      sessionVersion: user.sessionVersion + 1,
      restoredAt: restoreTime.toISOString(),
      cancelledDeletionRequestedAt: originalDeletionRequestedAt.toISOString(),
      cancelledScheduledPurgeAt: originalScheduledPurgeAt.toISOString(),
      auditEventId: auditEvent.id,
    };
  });
}

export interface PurgeDeletedAccountsInput {
  batchSize?: number;
  now?: Date;
  db?: typeof prisma;
}

export interface PurgeSingleAccountResult {
  userId: string;
  outcome: 'PURGED' | 'SKIPPED';
  reason?: 'NOT_FOUND' | 'NOT_ELIGIBLE' | 'ALREADY_ANONYMIZED' | 'NOT_EXPIRED' | 'CONCURRENT_CLAIM';
  deletedSessionsCount: number;
  deletedTokensCount: number;
  deletedOutboxCount: number;
  deletedConversationsCount: number;
  deletedMessagesCount: number;
  deletedPetsCount: number;
  anonymisedPetsCount: number;
  anonymisedBookingsCount: number;
  anonymisedPickupAuthorizationsCount: number;
  scrubbedSupportRequestsCount: number;
  scrubbedEmailLogsCount: number;
  redactedHandoverNotesCount: number;
  minimisedPaymentsCount: number;
}

export interface PurgeDeletedAccountsResult {
  success: boolean;
  batchSize: number;
  candidatesCount: number;
  purgedCount: number;
  skippedCount: number;
  failedCount: number;
  purgedUserIds: string[];
  skippedUserIds: string[];
  failedUserIds: string[];
  totals: {
    deletedSessionsCount: number;
    deletedTokensCount: number;
    deletedOutboxCount: number;
    deletedConversationsCount: number;
    deletedMessagesCount: number;
    deletedPetsCount: number;
    anonymisedPetsCount: number;
    anonymisedBookingsCount: number;
    anonymisedPickupAuthorizationsCount: number;
    scrubbedSupportRequestsCount: number;
    scrubbedEmailLogsCount: number;
    redactedHandoverNotesCount: number;
    minimisedPaymentsCount: number;
  };
}

function getSafePurgeErrorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; name?: unknown };
    if (typeof rec.code === 'string' && rec.code.trim()) {
      return rec.code.trim().slice(0, 40);
    }
    if (typeof rec.name === 'string' && rec.name.trim()) {
      return rec.name.trim().slice(0, 40);
    }
  }
  return 'PURGE_ERROR';
}

/**
 * Purges a single deletion-eligible CUSTOMER account inside its own atomic database transaction.
 *
 * Locking & concurrency:
 * - Acquires `SELECT ... FOR UPDATE` on the User row.
 * - Uses an atomic conditional `updateMany` claim requiring `anonymizedAt IS NULL` and
 *   `scheduledPurgeAt <= now` so concurrent purge runners cannot process the same account twice.
 *
 * Retention & anonymisation rules implemented (approved):
 * - Anonymises User identity (`email`, `name`, `phone`, `customerId`, `passwordHash`, `emailVerified`).
 * - Deletes ephemeral records (`Session`, `AuthToken`, `EmailOutbox`, `Message`, `Conversation`).
 * - Deletes `Pet` rows without bookings; anonymises booked pets once no active or future booking remains.
 * - Anonymises completed-service `Booking.petNameSnapshot`; active/future booking snapshots are deferred.
 * - Preserves `Booking` financial/service/status records, `BookingUnit`, `Payment`, and `HandoverEvent`.
 * - Redacts completed-service `PickupAuthorization`, `SupportRequest`, `EmailLog`, handover-note and
 *   booking-snapshot PII while preserving active services and essential operational/financial history.
 */
export async function purgeDeletedAccount(
  userId: string,
  options?: { now?: Date; db?: typeof prisma }
): Promise<PurgeSingleAccountResult> {
  const db = options?.db ?? prisma;
  const purgeTime = options?.now ?? new Date();

  return await db.$transaction(async (tx: Prisma.TransactionClient) => {
    if (typeof (tx as any)?.$queryRaw === 'function') {
      await (tx as any).$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    }

    const user = await queryUserById(tx, userId, {
      id: true,
      email: true,
      role: true,
      isActive: true,
      deletionRequestedAt: true,
      scheduledPurgeAt: true,
      anonymizedAt: true,
      sessionVersion: true,
    });

    const emptyCounts = {
      deletedSessionsCount: 0,
      deletedTokensCount: 0,
      deletedOutboxCount: 0,
      deletedConversationsCount: 0,
      deletedMessagesCount: 0,
      deletedPetsCount: 0,
      anonymisedPetsCount: 0,
      anonymisedBookingsCount: 0,
      anonymisedPickupAuthorizationsCount: 0,
      scrubbedSupportRequestsCount: 0,
      scrubbedEmailLogsCount: 0,
      redactedHandoverNotesCount: 0,
      minimisedPaymentsCount: 0,
    };

    if (!user) {
      return { userId, outcome: 'SKIPPED' as const, reason: 'NOT_FOUND' as const, ...emptyCounts };
    }

    if (user.anonymizedAt != null) {
      return { userId, outcome: 'SKIPPED' as const, reason: 'ALREADY_ANONYMIZED' as const, ...emptyCounts };
    }

    if (
      user.role !== 'CUSTOMER' ||
      user.deletionRequestedAt == null ||
      user.scheduledPurgeAt == null
    ) {
      return { userId, outcome: 'SKIPPED' as const, reason: 'NOT_ELIGIBLE' as const, ...emptyCounts };
    }

    if (new Date(user.scheduledPurgeAt).getTime() > purgeTime.getTime()) {
      return { userId, outcome: 'SKIPPED' as const, reason: 'NOT_EXPIRED' as const, ...emptyCounts };
    }

    // Atomic conditional claim so concurrent workers cannot both purge the same account
    const originalEmail = user.email;
    const anonymizedEmail = anonymisedEmailFor(user.id);
    const claimResult = await tx.user.updateMany({
      where: {
        id: user.id,
        role: 'CUSTOMER',
        deletionRequestedAt: { not: null },
        scheduledPurgeAt: { lte: purgeTime },
        anonymizedAt: null,
      },
      data: {
        email: anonymizedEmail,
        name: null,
        phone: null,
        customerId: null,
        passwordHash: null,
        emailVerified: null,
        isActive: false,
        sessionVersion: { increment: 1 },
        anonymizedAt: purgeTime,
      },
    });

    if (claimResult.count === 0) {
      return { userId, outcome: 'SKIPPED' as const, reason: 'CONCURRENT_CLAIM' as const, ...emptyCounts };
    }

    // Remove ephemeral account records
    const deletedSessions = await tx.session.deleteMany({ where: { userId: user.id } });
    const deletedTokens = await tx.authToken.deleteMany({ where: { userId: user.id } });
    const deletedOutbox = await tx.emailOutbox.deleteMany({ where: { userId: user.id } });

    const userConversations =
      typeof (tx as any)?.conversation?.findMany === 'function'
        ? await tx.conversation.findMany({
            where: { userId: user.id },
            select: { id: true },
          })
        : [];
    const conversationIds = userConversations.map((c) => c.id);

    let deletedMessagesCount = 0;
    if (conversationIds.length > 0 && typeof (tx as any)?.message?.deleteMany === 'function') {
      const deletedMessages = await tx.message.deleteMany({
        where: { conversationId: { in: conversationIds } },
      });
      deletedMessagesCount = deletedMessages.count;
    }

    const deletedConversations =
      typeof (tx as any)?.conversation?.deleteMany === 'function'
        ? await tx.conversation.deleteMany({ where: { userId: user.id } })
        : { count: 0 };

    // Apply approved Pet rules: delete unbooked pets, anonymise booked pets without active services
    const userPets =
      typeof (tx as any)?.pet?.findMany === 'function'
        ? await tx.pet.findMany({
            where: { ownerId: user.id },
            select: { id: true, archivedAt: true },
          })
        : [];

    const userBookings = await tx.booking.findMany({
      where: { customerId: user.id },
      select: { id: true, petId: true, status: true, endDate: true },
    });

    const petsWithBookingsSet = new Set<string>();
    const petsWithActiveBookingsSet = new Set<string>();

    for (const booking of userBookings) {
      if (booking.petId) {
        petsWithBookingsSet.add(booking.petId);
        if (isActiveBooking(booking, purgeTime)) {
          petsWithActiveBookingsSet.add(booking.petId);
        }
      }
    }

    const unbookedPetIds = userPets
      .filter((p) => !petsWithBookingsSet.has(p.id))
      .map((p) => p.id);
    const completedBookedPets = userPets.filter(
      (p) => petsWithBookingsSet.has(p.id) && !petsWithActiveBookingsSet.has(p.id)
    );

    let deletedPetsCount = 0;
    if (unbookedPetIds.length > 0) {
      const deletedPets = await tx.pet.deleteMany({
        where: { id: { in: unbookedPetIds }, ownerId: user.id },
      });
      deletedPetsCount = deletedPets.count;
    }

    let anonymisedPetsCount = 0;
    if (completedBookedPets.length > 0) {
      const unarchivedBookedIds = completedBookedPets
        .filter((p) => p.archivedAt == null)
        .map((p) => p.id);
      const alreadyArchivedBookedIds = completedBookedPets
        .filter((p) => p.archivedAt != null)
        .map((p) => p.id);

      if (unarchivedBookedIds.length > 0) {
        const resUnarchived = await tx.pet.updateMany({
          where: { id: { in: unarchivedBookedIds }, ownerId: user.id },
          data: {
            name: ANONYMISED_PET_NAME,
            breed: null,
            careNotes: null,
            archivedAt: purgeTime,
          },
        });
        anonymisedPetsCount += resUnarchived.count;
      }

      if (alreadyArchivedBookedIds.length > 0) {
        const resArchived = await tx.pet.updateMany({
          where: { id: { in: alreadyArchivedBookedIds }, ownerId: user.id },
          data: {
            name: ANONYMISED_PET_NAME,
            breed: null,
            careNotes: null,
          },
        });
        anonymisedPetsCount += resArchived.count;
      }
    }

    const anonymisedPickupAuthorizations =
      typeof (tx as any)?.pickupAuthorization?.updateMany === 'function'
        ? await tx.pickupAuthorization.updateMany({
            where: {
              booking: {
                customerId: user.id,
                status: { in: [...CLOSED_BOOKING_STATUSES] },
                endDate: { lt: purgeTime },
              },
            },
            data: {
              fullName: ANONYMISED_PERSON_NAME,
              phone: ANONYMISED_PHONE,
              verificationNote: null,
              revocationNote: null,
            },
          })
        : { count: 0 };

    const supportWhere = {
      OR: [{ userId: user.id }, { email: originalEmail }],
    };

    const scrubbedResolvedSupport =
      typeof (tx as any)?.supportRequest?.updateMany === 'function'
        ? await tx.supportRequest.updateMany({
            where: { AND: [supportWhere, { status: 'RESOLVED' }] },
            data: {
              email: anonymizedEmail,
              name: ANONYMISED_PERSON_NAME,
              message: ANONYMISED_SUPPORT_MESSAGE,
            },
          })
        : { count: 0 };

    const scrubbedOpenSupport =
      typeof (tx as any)?.supportRequest?.updateMany === 'function'
        ? await tx.supportRequest.updateMany({
            where: { AND: [supportWhere, { status: 'OPEN' }] },
            data: { message: ANONYMISED_SUPPORT_MESSAGE },
          })
        : { count: 0 };

    const scrubbedEmailLogs =
      typeof (tx as any)?.emailLog?.updateMany === 'function'
        ? await tx.emailLog.updateMany({
            where: {
              AND: [
                { OR: [{ userId: user.id }, { toEmail: originalEmail }] },
                {
                  OR: [
                    { template: { not: 'ACCOUNT_DELETION_CONFIRMATION' } },
                    { status: 'SENT' },
                    { attempts: { gte: 4 } },
                  ],
                },
              ],
            },
            data: {
              toEmail: anonymizedEmail,
              lastError: null,
              providerMessageId: null,
            },
          })
        : { count: 0 };

    const redactedHandoverNotes =
      typeof (tx as any)?.handoverEvent?.updateMany === 'function'
        ? await tx.handoverEvent.updateMany({
            where: {
              note: { not: null },
              booking: {
                customerId: user.id,
                status: { in: [...CLOSED_BOOKING_STATUSES] },
                endDate: { lt: purgeTime },
              },
            },
            data: { note: null },
          })
        : { count: 0 };

    const minimisedPayments =
      typeof (tx as any)?.payment?.updateMany === 'function'
        ? await tx.payment.updateMany({
            where: { booking: { customerId: user.id } },
            data: {
              accessCode: null,
              verifySummary: Prisma.DbNull,
              gatewayResponse: null,
            },
          })
        : { count: 0 };

    // Apply approved Booking snapshot anonymisation while preserving financial & operational history
    const updatedBookings = await tx.booking.updateMany({
      where: {
        customerId: user.id,
        status: { in: [...CLOSED_BOOKING_STATUSES] },
        endDate: { lt: purgeTime },
      },
      data: { petNameSnapshot: ANONYMISED_PET_NAME },
    });

    // Record privacy-safe AuditEvent with zero PII
    await tx.auditEvent.create({
      data: {
        actorId: null,
        actorRole: null,
        action: 'ACCOUNT_PURGED',
        entityType: 'User',
        entityId: user.id,
        before: {
          deletionRequestedAt: new Date(user.deletionRequestedAt).toISOString(),
          scheduledPurgeAt: new Date(user.scheduledPurgeAt).toISOString(),
          anonymizedAt: null,
        },
        after: {
          isActive: false,
          anonymizedAt: purgeTime.toISOString(),
          deletedSessionsCount: deletedSessions.count,
          deletedTokensCount: deletedTokens.count,
          deletedOutboxCount: deletedOutbox.count,
          deletedConversationsCount: deletedConversations.count,
          deletedMessagesCount,
          deletedPetsCount,
          anonymisedPetsCount,
          anonymisedBookingsCount: updatedBookings.count,
          anonymisedPickupAuthorizationsCount: anonymisedPickupAuthorizations.count,
          scrubbedSupportRequestsCount:
            scrubbedResolvedSupport.count + scrubbedOpenSupport.count,
          scrubbedEmailLogsCount: scrubbedEmailLogs.count,
          redactedHandoverNotesCount: redactedHandoverNotes.count,
          minimisedPaymentsCount: minimisedPayments.count,
        },
        note: 'Scheduled 30-day account deletion purge completed',
      },
    });

    return {
      userId: user.id,
      outcome: 'PURGED' as const,
      deletedSessionsCount: deletedSessions.count,
      deletedTokensCount: deletedTokens.count,
      deletedOutboxCount: deletedOutbox.count,
      deletedConversationsCount: deletedConversations.count,
      deletedMessagesCount,
      deletedPetsCount,
      anonymisedPetsCount,
      anonymisedBookingsCount: updatedBookings.count,
      anonymisedPickupAuthorizationsCount: anonymisedPickupAuthorizations.count,
      scrubbedSupportRequestsCount:
        scrubbedResolvedSupport.count + scrubbedOpenSupport.count,
      scrubbedEmailLogsCount: scrubbedEmailLogs.count,
      redactedHandoverNotesCount: redactedHandoverNotes.count,
      minimisedPaymentsCount: minimisedPayments.count,
    };
  });
}

/**
 * Scheduled account-purge runner.
 * Processes bounded batches of deletion-eligible CUSTOMER accounts whose 30-day grace
 * period has expired (`scheduledPurgeAt <= now` and `anonymizedAt IS NULL`).
 * Isolates failures per account so one error does not abort other eligible accounts.
 * Logs only non-PII integer counts and opaque error codes.
 */
export async function purgeDeletedAccounts(
  input?: PurgeDeletedAccountsInput
): Promise<PurgeDeletedAccountsResult> {
  const db = input?.db ?? prisma;
  const now = input?.now ?? new Date();
  const startedAt = new Date();
  const rawBatchSize = input?.batchSize ?? DEFAULT_PURGE_BATCH_SIZE;
  const batchSize = Math.min(MAX_PURGE_BATCH_SIZE, Math.max(1, Math.trunc(rawBatchSize)));

  console.info(
    `[account-purge] Starting scheduled purge run (batchSize=${batchSize}, cutoff=${now.toISOString()}, startedAt=${startedAt.toISOString()})`
  );

  const candidates = await db.user.findMany({
    where: {
      role: 'CUSTOMER',
      deletionRequestedAt: { not: null },
      scheduledPurgeAt: { lte: now },
      anonymizedAt: null,
    },
    select: { id: true },
    orderBy: { scheduledPurgeAt: 'asc' },
    take: batchSize,
  });

  const purgedUserIds: string[] = [];
  const skippedUserIds: string[] = [];
  const failedUserIds: string[] = [];
  const totals = {
    deletedSessionsCount: 0,
    deletedTokensCount: 0,
    deletedOutboxCount: 0,
    deletedConversationsCount: 0,
    deletedMessagesCount: 0,
    deletedPetsCount: 0,
    anonymisedPetsCount: 0,
    anonymisedBookingsCount: 0,
    anonymisedPickupAuthorizationsCount: 0,
    scrubbedSupportRequestsCount: 0,
    scrubbedEmailLogsCount: 0,
    redactedHandoverNotesCount: 0,
    minimisedPaymentsCount: 0,
  };

  for (const candidate of candidates) {
    try {
      const outcome = await purgeDeletedAccount(candidate.id, { now, db });
      if (outcome.outcome === 'PURGED') {
        purgedUserIds.push(candidate.id);
        totals.deletedSessionsCount += outcome.deletedSessionsCount;
        totals.deletedTokensCount += outcome.deletedTokensCount;
        totals.deletedOutboxCount += outcome.deletedOutboxCount;
        totals.deletedConversationsCount += outcome.deletedConversationsCount;
        totals.deletedMessagesCount += outcome.deletedMessagesCount;
        totals.deletedPetsCount += outcome.deletedPetsCount;
        totals.anonymisedPetsCount += outcome.anonymisedPetsCount;
        totals.anonymisedBookingsCount += outcome.anonymisedBookingsCount;
        totals.anonymisedPickupAuthorizationsCount +=
          outcome.anonymisedPickupAuthorizationsCount;
        totals.scrubbedSupportRequestsCount += outcome.scrubbedSupportRequestsCount;
        totals.scrubbedEmailLogsCount += outcome.scrubbedEmailLogsCount;
        totals.redactedHandoverNotesCount += outcome.redactedHandoverNotesCount;
        totals.minimisedPaymentsCount += outcome.minimisedPaymentsCount;
      } else {
        skippedUserIds.push(candidate.id);
      }
    } catch (err) {
      failedUserIds.push(candidate.id);
      console.error(
        `[account-purge] Failed to purge account userId=${candidate.id} code=${getSafePurgeErrorCode(err)}`
      );
    }
  }

  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
  console.info(
    `[account-purge] Completed scheduled purge run: candidates=${candidates.length}, purged=${purgedUserIds.length}, skipped=${skippedUserIds.length}, failed=${failedUserIds.length}, startedAt=${startedAt.toISOString()}, finishedAt=${finishedAt.toISOString()}, durationMs=${durationMs}`
  );

  return {
    success: failedUserIds.length === 0,
    batchSize,
    candidatesCount: candidates.length,
    purgedCount: purgedUserIds.length,
    skippedCount: skippedUserIds.length,
    failedCount: failedUserIds.length,
    purgedUserIds,
    skippedUserIds,
    failedUserIds,
    totals,
  };
}
