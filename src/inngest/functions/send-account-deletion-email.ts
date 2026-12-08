import crypto from 'node:crypto';
import { NonRetriableError, RetryAfterError } from 'inngest';
import { inngest } from '@/inngest/client';
import prisma from '@/lib/prisma';
import {
  sendAccountDeletionConfirmationDirect,
  type SendEmailResult,
} from '@/lib/email';
import type { Transporter } from 'nodemailer';

export const ACCOUNT_DELETION_CONFIRMATION_EVENT =
  'account/deletion-confirmation.email.requested';

export const EMAIL_LOG_LEASE_PREFIX = '__IN_FLIGHT__:';
export const EMAIL_LOG_IN_FLIGHT_LEASE_MS = 5 * 60 * 1000; // 5 minutes
const MAX_EMAIL_LOG_ATTEMPTS = 4;

export interface ProcessAccountDeletionEmailOptions {
  name?: string | null;
  deletionRequestedAt?: string;
  scheduledPurgeAt?: string;
  transporter?: Transporter;
  db?: typeof prisma;
  now?: Date;
  getNow?: () => Date;
  leaseMs?: number;
  leaseRenewIntervalMs?: number;
}

export function formatInFlightLease(expiresAt: Date, claimId: string): string {
  return `${EMAIL_LOG_LEASE_PREFIX}${expiresAt.toISOString()}:${claimId}`;
}

/**
 * Parses an in-flight lease marker stored in EmailLog.lastError.
 * Format: "__IN_FLIGHT__:<ISO-8601 expiry>:<claimId>"
 */
export function parseInFlightLease(
  lastError: string | null | undefined
): { expiresAt: Date; claimId: string } | null {
  if (typeof lastError !== 'string' || !lastError.startsWith(EMAIL_LOG_LEASE_PREFIX)) {
    return null;
  }
  const rest = lastError.slice(EMAIL_LOG_LEASE_PREFIX.length);
  const lastColon = rest.lastIndexOf(':');
  if (lastColon <= 0) {
    return null;
  }
  const isoPart = rest.slice(0, lastColon);
  const claimId = rest.slice(lastColon + 1);
  const expiresAt = new Date(isoPart);
  if (!claimId || Number.isNaN(expiresAt.getTime())) {
    return null;
  }
  return { expiresAt, claimId };
}

export interface ProcessAccountDeletionEmailResult {
  success: boolean;
  emailLogId: string;
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  reason?: string;
  messageId?: string;
  error?: string;
  retryable?: boolean;
  attempts?: number;
  delayMs?: number;
}

/**
 * Processes an EmailLog record for the final ACCOUNT_DELETION_CONFIRMATION notice.
 * Explicit exception to ordinary locked-account suppression: sends ONLY if the account
 * has a pending deletion request and has not yet been anonymized at Day 30.
 */
export async function processAccountDeletionEmailLog(
  emailLogId: string,
  options?: ProcessAccountDeletionEmailOptions
): Promise<ProcessAccountDeletionEmailResult> {
  const db = options?.db ?? prisma;
  const getNow =
    options?.getNow ??
    (options?.now ? () => new Date(options.now!.getTime()) : () => new Date());
  const now = options?.now ?? getNow();
  const leaseMs =
    typeof options?.leaseMs === 'number' && options.leaseMs > 0
      ? options.leaseMs
      : EMAIL_LOG_IN_FLIGHT_LEASE_MS;
  const leaseRenewIntervalMs =
    typeof options?.leaseRenewIntervalMs === 'number' && options.leaseRenewIntervalMs > 0
      ? options.leaseRenewIntervalMs
      : Math.max(1000, Math.floor(leaseMs / 2));

  const existing = await db.emailLog.findUnique({
    where: { id: emailLogId },
  });

  if (!existing) {
    return {
      success: false,
      emailLogId,
      status: 'FAILED',
      error: 'EmailLog record not found.',
      retryable: false,
    };
  }

  if (existing.template !== 'ACCOUNT_DELETION_CONFIRMATION') {
    return {
      success: false,
      emailLogId,
      status: 'FAILED',
      error: 'Invalid EmailLog template for deletion confirmation worker.',
      retryable: false,
    };
  }

  if (existing.status === 'SENT') {
    return {
      success: true,
      emailLogId,
      status: 'SKIPPED',
      reason: 'ALREADY_SENT',
    };
  }

  // Reject concurrent delivery attempts while another worker holds a valid in-flight lease
  const existingLease = parseInFlightLease(existing.lastError);
  if (existingLease && existingLease.expiresAt.getTime() > now.getTime()) {
    return {
      success: false,
      emailLogId,
      status: 'SKIPPED',
      reason: 'ALREADY_PROCESSING',
      error: 'Deletion confirmation email is currently being processed by another worker.',
      retryable: true,
      delayMs: 30000,
    };
  }

  if (existing.attempts >= MAX_EMAIL_LOG_ATTEMPTS) {
    if (existing.status === 'PENDING' && existingLease && typeof (db as any)?.emailLog?.updateMany === 'function') {
      await db.emailLog.updateMany({
        where: {
          id: emailLogId,
          status: 'PENDING',
          lastError: existing.lastError ?? null,
        },
        data: {
          status: 'FAILED',
          lastError: 'Maximum delivery attempts exceeded.',
        },
      });
    }
    return {
      success: false,
      emailLogId,
      status: 'FAILED',
      error: 'Maximum delivery attempts exceeded.',
      retryable: false,
      attempts: existing.attempts,
    };
  }

  // Verify the linked user exists and has not already been anonymized
  let user: {
    id: string;
    name: string | null;
    deletionRequestedAt: Date | null;
    scheduledPurgeAt: Date | null;
    anonymizedAt: Date | null;
  } | null = null;

  if (existing.userId) {
    const userQuery = {
      where: { id: existing.userId },
      select: {
        id: true,
        name: true,
        deletionRequestedAt: true,
        scheduledPurgeAt: true,
        anonymizedAt: true,
      },
    };
    user =
      typeof (db as any)?.user?.findUnique === 'function'
        ? await db.user.findUnique(userQuery)
        : typeof (db as any)?.user?.findFirst === 'function'
        ? await db.user.findFirst(userQuery)
        : null;
  }

  if (!user || user.anonymizedAt != null || existing.toEmail === 'anonymized@invalid') {
    return {
      success: true,
      emailLogId,
      status: 'SKIPPED',
      reason: 'ACCOUNT_ANONYMIZED',
    };
  }

  if (!user.deletionRequestedAt || !user.scheduledPurgeAt) {
    return {
      success: false,
      emailLogId,
      status: 'FAILED',
      error: 'Account does not have an active deletion request.',
      retryable: false,
    };
  }

  // Atomic CAS claim with an exclusive in-flight lease stored in EmailLog.lastError.
  // Matches exact status, attempts, and prior lastError so concurrent workers (e.g. fallback + Inngest)
  // cannot double-claim while SMTP delivery is in flight.
  const claimId = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + leaseMs);
  let currentLeaseToken = formatInFlightLease(leaseExpiresAt, claimId);
  const priorLastError = existing.lastError ?? null;

  const claimResult = await db.emailLog.updateMany({
    where: {
      id: emailLogId,
      status: { in: ['PENDING', 'FAILED'] },
      attempts: existing.attempts,
      lastError: priorLastError,
    },
    data: {
      attempts: { increment: 1 },
      lastError: currentLeaseToken,
    },
  });

  if (claimResult.count === 0) {
    const current = await db.emailLog.findUnique({ where: { id: emailLogId } });
    if (current?.status === 'SENT') {
      return {
        success: true,
        emailLogId,
        status: 'SKIPPED',
        reason: 'ALREADY_SENT',
      };
    }
    const currentLease = parseInFlightLease(current?.lastError);
    return {
      success: false,
      emailLogId,
      status: 'SKIPPED',
      reason: currentLease ? 'ALREADY_PROCESSING' : 'CONCURRENT_CLAIM',
      retryable: true,
      delayMs: 30000,
    };
  }

  const nextAttempts = existing.attempts + 1;
  const deletionRequestedAt =
    options?.deletionRequestedAt ? new Date(options.deletionRequestedAt) : user.deletionRequestedAt;
  const scheduledPurgeAt =
    options?.scheduledPurgeAt ? new Date(options.scheduledPurgeAt) : user.scheduledPurgeAt;

  let sendResult: SendEmailResult;
  let stopped = false;
  let renewalInFlight: Promise<void> | null = null;
  const renewTimer = setInterval(() => {
    if (stopped || renewalInFlight) return;
    renewalInFlight = (async () => {
      try {
        const nextExpiresAt = new Date(getNow().getTime() + leaseMs);
        const nextLeaseToken = formatInFlightLease(nextExpiresAt, claimId);
        if (typeof (db as any)?.emailLog?.updateMany === 'function') {
          const renewed = await db.emailLog.updateMany({
            where: {
              id: emailLogId,
              status: { in: ['PENDING', 'FAILED'] },
              lastError: currentLeaseToken,
            },
            data: {
              lastError: nextLeaseToken,
            },
          });
          if (renewed.count > 0) {
            currentLeaseToken = nextLeaseToken;
          }
        }
      } catch {
        // Best-effort heartbeat; failure leaves current lease unchanged until timeout
      } finally {
        renewalInFlight = null;
      }
    })();
  }, leaseRenewIntervalMs);

  if (typeof (renewTimer as any)?.unref === 'function') {
    (renewTimer as any).unref();
  }

  try {
    sendResult = await sendAccountDeletionConfirmationDirect({
      toEmail: existing.toEmail,
      name: options?.name ?? user.name,
      deletionRequestedAt,
      scheduledPurgeAt,
      transporter: options?.transporter,
    });
  } catch (err: any) {
    sendResult = {
      success: false,
      error: `Unexpected email dispatch error: ${err?.message || 'Unknown error'}`,
      retryable: true,
      permanent: false,
    };
  } finally {
    stopped = true;
    clearInterval(renewTimer);
    if (renewalInFlight) {
      await renewalInFlight;
    }
  }

  if (sendResult.success) {
    const sentData = {
      status: 'SENT' as const,
      sentAt: new Date(),
      providerMessageId: sendResult.messageId || null,
      lastError: null,
    };
    if (typeof (db as any)?.emailLog?.updateMany === 'function') {
      await db.emailLog.updateMany({
        where: {
          id: emailLogId,
          status: { in: ['PENDING', 'FAILED'] },
        },
        data: sentData,
      });
    } else {
      await db.emailLog.update({
        where: { id: emailLogId },
        data: sentData,
      });
    }

    return {
      success: true,
      emailLogId,
      status: 'SENT',
      messageId: sendResult.messageId,
      attempts: nextAttempts,
    };
  }

  const errorMsg = (sendResult.error || 'SMTP delivery failed').slice(0, 500);
  const isRetryable = Boolean(sendResult.retryable) && nextAttempts < MAX_EMAIL_LOG_ATTEMPTS;

  if (typeof (db as any)?.emailLog?.updateMany === 'function') {
    await db.emailLog.updateMany({
      where: {
        id: emailLogId,
        status: { in: ['PENDING', 'FAILED'] },
        lastError: currentLeaseToken,
      },
      data: {
        status: 'FAILED',
        lastError: errorMsg,
      },
    });
  } else {
    await db.emailLog.update({
      where: { id: emailLogId },
      data: {
        status: 'FAILED',
        lastError: errorMsg,
      },
    });
  }

  if (isRetryable) {
    const delayMs = Math.pow(2, nextAttempts) * 30 * 1000;
    return {
      success: false,
      emailLogId,
      status: 'FAILED',
      error: errorMsg,
      retryable: true,
      attempts: nextAttempts,
      delayMs,
    };
  }

  return {
    success: false,
    emailLogId,
    status: 'FAILED',
    error: errorMsg,
    retryable: false,
    attempts: nextAttempts,
  };
}

/**
 * Dedicated Inngest Background Function: Final Account Deletion Confirmation Email
 *
 * Explicit exception to ordinary locked-account suppression; uses EmailLog
 * (template ACCOUNT_DELETION_CONFIRMATION) and never routes through EmailOutbox.
 */
export const sendAccountDeletionConfirmationFunction = inngest.createFunction(
  {
    id: 'send-account-deletion-confirmation',
    name: 'Send Account Deletion Confirmation Email',
    retries: 3,
    triggers: [{ event: ACCOUNT_DELETION_CONFIRMATION_EVENT }],
  },
  async ({ event, step }: { event: any; step: any }) => {
    const {
      emailLogId,
      name,
      deletionRequestedAt,
      scheduledPurgeAt,
    } = (event.data || {}) as {
      emailLogId?: string;
      name?: string;
      deletionRequestedAt?: string;
      scheduledPurgeAt?: string;
    };

    if (!emailLogId || typeof emailLogId !== 'string') {
      throw new NonRetriableError('Missing or invalid emailLogId in event payload.');
    }

    const result = await step.run('deliver-account-deletion-confirmation', async () => {
      return await processAccountDeletionEmailLog(emailLogId, {
        name,
        deletionRequestedAt,
        scheduledPurgeAt,
      });
    });

    if (result.success) {
      return {
        status: result.status,
        emailLogId,
        messageId: result.messageId,
        reason: result.reason,
      };
    }

    if (!result.retryable) {
      throw new NonRetriableError(
        result.error || 'Permanent deletion confirmation email delivery failure.'
      );
    }

    throw new RetryAfterError(
      result.error || 'Transient deletion confirmation email delivery failure.',
      result.delayMs || 30000
    );
  }
);
