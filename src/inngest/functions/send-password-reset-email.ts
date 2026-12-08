import { NonRetriableError, RetryAfterError } from 'inngest';
import { inngest } from '@/inngest/client';
import prisma from '@/lib/prisma';
import {
  claimOutboxRecordForProcessing,
  markOutboxRecordSent,
  markOutboxRecordFailed,
  suppressOutboxRecordIfUserLocked,
} from '@/lib/outbox';
import { sendPasswordResetEmailFromPayload, type SendEmailResult } from '@/lib/email';
import type { Transporter } from 'nodemailer';

export interface ProcessPasswordResetEmailOptions {
  name?: string;
  transporter?: Transporter;
}

export interface ProcessPasswordResetEmailResult {
  success: boolean;
  outboxId: string;
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  reason?: string;
  messageId?: string;
  error?: string;
  retryable?: boolean;
  attempts?: number;
  delayMs?: number;
}

/**
 * Core outbox processing logic for password reset emails.
 * Shared between the Inngest worker and the immediate event-dispatch fallback.
 */
export async function processOutboxPasswordResetEmail(
  outboxId: string,
  options?: ProcessPasswordResetEmailOptions
): Promise<ProcessPasswordResetEmailResult> {
  const existing = await prisma.emailOutbox.findUnique({
    where: { id: outboxId },
  });

  if (!existing) {
    return {
      success: false,
      outboxId,
      status: 'FAILED',
      error: 'Outbox record not found.',
      retryable: false,
    };
  }

  if (existing.status === 'SENT') {
    return {
      success: true,
      outboxId,
      status: 'SKIPPED',
      reason: 'ALREADY_SENT',
    };
  }

  if (await suppressOutboxRecordIfUserLocked(existing)) {
    return {
      success: true,
      outboxId,
      status: 'SKIPPED',
      reason: 'ACCOUNT_LOCKED',
    };
  }

  const claimedRecord = await claimOutboxRecordForProcessing(outboxId);

  if (!claimedRecord) {
    const current = await prisma.emailOutbox.findUnique({
      where: { id: outboxId },
    });

    if (current?.status === 'SENT') {
      return {
        success: true,
        outboxId,
        status: 'SKIPPED',
        reason: 'ALREADY_SENT',
      };
    }

    if (current?.status === 'PROCESSING') {
      return {
        success: false,
        outboxId,
        status: 'FAILED',
        retryable: true,
        reason: 'ALREADY_PROCESSING',
        error: 'Outbox record is currently locked by another worker in PROCESSING.',
        delayMs: 60000,
      };
    }

    return {
      success: false,
      outboxId,
      status: 'SKIPPED',
      reason: 'COULD_NOT_CLAIM',
      retryable: true,
    };
  }

  if (!claimedRecord.encryptedPayload) {
    const errorMsg = 'No encrypted payload found in outbox record.';
    await markOutboxRecordFailed(claimedRecord.id, errorMsg);
    return {
      success: false,
      outboxId,
      status: 'FAILED',
      error: errorMsg,
      retryable: false,
      attempts: claimedRecord.attempts,
    };
  }

  // Re-verify account status immediately before SMTP delivery
  if (await suppressOutboxRecordIfUserLocked(claimedRecord)) {
    return {
      success: true,
      outboxId,
      status: 'SKIPPED',
      reason: 'ACCOUNT_LOCKED',
      attempts: claimedRecord.attempts,
    };
  }

  let sendResult: SendEmailResult;
  try {
    sendResult = await sendPasswordResetEmailFromPayload({
      toEmail: claimedRecord.toEmail,
      encryptedPayload: claimedRecord.encryptedPayload,
      name: options?.name,
      transporter: options?.transporter,
    });
  } catch (err: any) {
    sendResult = {
      success: false,
      error: `Unexpected email dispatch error: ${err?.message || 'Unknown error'}`,
      retryable: true,
      permanent: false,
    };
  }

  if (sendResult.success) {
    await markOutboxRecordSent(claimedRecord.id);
    return {
      success: true,
      outboxId,
      status: 'SENT',
      messageId: sendResult.messageId,
      attempts: claimedRecord.attempts,
    };
  }

  const errorMsg = (sendResult.error || 'SMTP delivery failed').slice(0, 500);
  const isRetryable = Boolean(sendResult.retryable) && claimedRecord.attempts < 3;

  if (isRetryable) {
    const delaySeconds = Math.pow(2, claimedRecord.attempts) * 30;
    const delayMs = delaySeconds * 1000;
    const nextScheduledAt = new Date(Date.now() + delayMs);

    await markOutboxRecordFailed(claimedRecord.id, errorMsg, nextScheduledAt);

    return {
      success: false,
      outboxId,
      status: 'FAILED',
      error: errorMsg,
      retryable: true,
      attempts: claimedRecord.attempts,
      delayMs,
    };
  }

  await markOutboxRecordFailed(claimedRecord.id, errorMsg);

  return {
    success: false,
    outboxId,
    status: 'FAILED',
    error: errorMsg,
    retryable: false,
    attempts: claimedRecord.attempts,
  };
}

/**
 * Inngest Background Function: Password Reset Email Delivery
 */
export const sendPasswordResetEmailFunction = inngest.createFunction(
  {
    id: 'send-password-reset-email',
    name: 'Send Password Reset Email',
    retries: 3,
    triggers: [{ event: 'auth/password-reset.email.requested' }],
  },
  async ({ event, step }: { event: any; step: any }) => {
    const { outboxId, name } = (event.data || {}) as { outboxId?: string; name?: string };

    if (!outboxId || typeof outboxId !== 'string') {
      throw new NonRetriableError('Missing or invalid outboxId in event payload.');
    }

    const result = await step.run('deliver-password-reset-email', async () => {
      return await processOutboxPasswordResetEmail(outboxId, { name });
    });

    if (result.success) {
      return {
        status: result.status,
        outboxId,
        messageId: result.messageId,
        reason: result.reason,
      };
    }

    if (result.reason === 'ALREADY_PROCESSING') {
      throw new RetryAfterError('Outbox record is currently locked by another worker in PROCESSING.', 60000);
    }

    if (!result.retryable) {
      throw new NonRetriableError(result.error || 'Permanent password reset email delivery failure.');
    }

    const delayMs = result.delayMs || 30000;
    throw new RetryAfterError(result.error || 'Transient password reset email delivery failure.', delayMs);
  }
);
