import { serve } from 'inngest/next';
import { inngest } from '@/inngest/client';
import { sendVerificationEmailFunction } from '@/inngest/functions/send-verification-email';
import { sendWelcomeEmailFunction } from '@/inngest/functions/send-welcome-email';
import { sendPasswordResetEmailFunction } from '@/inngest/functions/send-password-reset-email';
import { sendAccountDeletionConfirmationFunction } from '@/inngest/functions/send-account-deletion-email';
import { purgeDeletedAccountsFunction } from '@/inngest/functions/purge-deleted-accounts';
import { recoverStrandedOutboxFunction } from '@/inngest/functions/recover-stranded-outbox';
import { retentionCleanupFunction } from '@/inngest/functions/retention-cleanup';

/**
 * Inngest API Route Handler
 *
 * Serves the Inngest execution pipeline via Next.js App Router.
 * Handles introspection, function registration, event dispatch, and execution steps.
 * Registers background email dispatch functions and scheduled cleanup jobs.
 * Automatically utilizes INNGEST_SIGNING_KEY and INNGEST_EVENT_KEY from environment variables.
 */
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    sendVerificationEmailFunction,
    sendWelcomeEmailFunction,
    sendPasswordResetEmailFunction,
    sendAccountDeletionConfirmationFunction,
    purgeDeletedAccountsFunction,
    recoverStrandedOutboxFunction,
    retentionCleanupFunction,
  ],
});
