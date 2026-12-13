import Link from 'next/link';
import { cookies } from 'next/headers';
import { formatScheduledPurgeAt } from '@/lib/account-deletion-ui';
import {
  DELETION_CONFIRMATION_COOKIE_NAME,
  verifyDeletionConfirmation,
} from '@/lib/deletion-confirmation';

export const dynamic = 'force-dynamic';

export default function AccountDeletionConfirmationPage() {
  const confirmation = verifyDeletionConfirmation(
    cookies().get(DELETION_CONFIRMATION_COOKIE_NAME)?.value
  );
  const formattedPurgeAt = confirmation
    ? formatScheduledPurgeAt(confirmation.scheduledPurgeAt)
    : null;

  if (!confirmation) {
    return (
      <main className="min-h-[calc(100dvh-5rem)] bg-background px-4 py-10 sm:py-16">
        <div className="mx-auto max-w-lg rounded-3xl border border-outline-variant bg-surface-container-lowest p-6 sm:p-8 shadow-soft space-y-5 text-center">
          <p className="type-body-medium text-on-surface-variant leading-relaxed">
            Your account deletion confirmation is no longer available. Please sign in or
            contact support for more information.
          </p>
          <Link
            href="/auth?mode=login"
            className="type-label-large inline-flex w-full items-center justify-center rounded-full bg-primary px-5 py-3 font-bold text-on-primary hover:brightness-105 active:scale-[0.98] transition-all"
          >
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-[calc(100dvh-5rem)] bg-background px-4 py-10 sm:py-16">
      <div
        role="status"
        aria-live="polite"
        className="mx-auto max-w-lg rounded-3xl border border-primary bg-surface-container-lowest p-6 sm:p-8 shadow-soft space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-2">
            <span className="inline-flex items-center rounded-full bg-success-container px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-on-success-container">
              Deletion request accepted
            </span>
            <h1 className="type-title-large font-bold text-on-surface">
              Your account is locked
            </h1>
          </div>
          <span
            aria-hidden="true"
            className="hidden sm:flex w-9 h-9 rounded-full bg-success-container text-on-success-container items-center justify-center font-bold shrink-0"
          >
            ✓
          </span>
        </div>

        <p className="type-body-medium text-on-surface-variant leading-relaxed">
          Your deletion request was accepted. The account is locked now, you have been signed
          out, and all active sessions have been revoked.
        </p>

        <div className="rounded-xl bg-background border border-outline-variant p-4 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Permanent anonymisation and purge scheduled for
          </p>
          <p className="type-title-medium font-bold text-on-surface">
            {formattedPurgeAt ?? 'The scheduled date was not returned.'}
          </p>
        </div>

        <div className="rounded-xl bg-primary-container border border-outline-variant p-4 space-y-2">
          <p className="text-xs font-bold text-on-primary-container">
            Changed your mind? Restore your account during the grace period.
          </p>
          <p className="text-xs text-on-primary-container leading-relaxed">
            You can cancel this request and restore access to your account at any time during
            the 30-day grace period. Use your email, 4-digit Customer ID and current password
            to restore access before the scheduled deletion date.
          </p>
          <Link
            href="/auth/restore"
            className="inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-xs font-bold text-on-primary hover:brightness-105 active:scale-[0.98] transition-all"
          >
            Restore account
          </Link>
        </div>

        <div className="rounded-xl bg-primary-container border border-outline-variant p-4 space-y-1.5">
          <p className="text-xs font-bold text-on-primary-container">
            Restoration ends when permanent deletion begins.
          </p>
          <p className="text-xs text-on-primary-container leading-relaxed">
            If the 30-day grace period expires without cancellation, the account&apos;s
            eligible data is permanently purged or anonymised according to the retention
            policy. Required booking, payment and operational records may be retained.
          </p>
        </div>

        <p className="text-xs text-on-surface-variant leading-relaxed">
          You may close this page. You can restore access from the sign-in page at any time
          before the scheduled deletion date.
        </p>
      </div>
    </main>
  );
}
