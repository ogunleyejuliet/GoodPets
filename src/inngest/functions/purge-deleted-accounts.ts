import { RetryAfterError } from 'inngest';
import { inngest } from '@/inngest/client';
import prisma from '@/lib/prisma';
import {
  DEFAULT_PURGE_BATCH_SIZE,
  purgeDeletedAccounts,
  type PurgeDeletedAccountsResult,
} from '@/lib/account-deletion';

export const ACCOUNT_PURGE_CRON = 'TZ=Africa/Lagos 0 2 * * *';

export interface RunScheduledAccountPurgeResult {
  success: boolean;
  batchSize: number;
  candidatesCount: number;
  purgedCount: number;
  skippedCount: number;
  failedCount: number;
  totals: PurgeDeletedAccountsResult['totals'];
}

/**
 * Executes one bounded scheduled purge batch via the central account-deletion service
 * and returns strictly non-PII integer counts for Inngest observability.
 */
export async function runScheduledAccountPurge(options?: {
  batchSize?: number;
  now?: Date;
  db?: typeof prisma;
}): Promise<RunScheduledAccountPurgeResult> {
  const res = await purgeDeletedAccounts({
    batchSize: options?.batchSize ?? DEFAULT_PURGE_BATCH_SIZE,
    now: options?.now,
    db: options?.db,
  });

  return {
    success: res.success,
    batchSize: res.batchSize,
    candidatesCount: res.candidatesCount,
    purgedCount: res.purgedCount,
    skippedCount: res.skippedCount,
    failedCount: res.failedCount,
    totals: res.totals,
  };
}

/**
 * Scheduled Inngest Cron Function: Permanent 30-Day Account Purge
 *
 * Runs daily at 02:00 Africa/Lagos (WAT) to permanently anonymise CUSTOMER accounts whose
 * 30-day grace period has elapsed (`scheduledPurgeAt <= now` and `anonymizedAt IS NULL`).
 * Idempotent and failure-isolated per account; retries cleanly if any individual account failed.
 */
export const purgeDeletedAccountsFunction = inngest.createFunction(
  {
    id: 'purge-deleted-accounts',
    name: 'Purge Deleted Accounts After 30-Day Grace Period',
    retries: 2,
    triggers: [{ cron: ACCOUNT_PURGE_CRON }],
  },
  async ({ step }: { step: any }) => {
    const summary = await step.run('purge-deleted-accounts-batch', async () => {
      return await runScheduledAccountPurge();
    });

    if (summary.failedCount > 0) {
      throw new RetryAfterError(
        `Account purge completed with ${summary.failedCount} failed account(s); scheduling retry.`,
        60000
      );
    }

    return summary;
  }
);
