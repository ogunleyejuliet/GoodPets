import { RetryAfterError } from 'inngest';
import { inngest } from '@/inngest/client';
import prisma from '@/lib/prisma';
import {
  RETENTION_MAX_BATCHES,
  runRetentionCleanup,
  type RetentionRunResult,
} from '@/lib/retention';

export const RETENTION_CLEANUP_CRON = 'TZ=Africa/Lagos 0 3 * * *';

export interface RunScheduledRetentionCleanupResult {
  success: boolean;
  totalAffected: number;
  tables: RetentionRunResult['tables'];
}

export async function runScheduledRetentionCleanup(options?: {
  now?: Date;
  db?: typeof prisma;
  maxBatches?: number;
}): Promise<RunScheduledRetentionCleanupResult> {
  const result = await runRetentionCleanup({
    now: options?.now,
    db: options?.db,
    maxBatches: options?.maxBatches ?? RETENTION_MAX_BATCHES,
  });

  return {
    success: result.success,
    totalAffected: result.totalAffected,
    tables: result.tables,
  };
}

export const retentionCleanupFunction = inngest.createFunction(
  {
    id: 'retention-cleanup',
    name: 'Retention Cleanup',
    retries: 2,
    triggers: [{ cron: RETENTION_CLEANUP_CRON }],
  },
  async ({ step }: { step: any }) => {
    return await step.run('retention-cleanup-batch', async () => {
      const summary = await runScheduledRetentionCleanup();

      if (!summary.success) {
        throw new RetryAfterError(
          `Retention cleanup completed with ${summary.tables.filter((table) => table.error).length} failed table(s); scheduling retry.`,
          60000
        );
      }

      return summary;
    });
  }
);
