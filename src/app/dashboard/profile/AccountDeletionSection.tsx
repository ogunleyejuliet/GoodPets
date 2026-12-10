'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import {
  type AccountDeletionFormErrors,
  announceAccountDeletionRequested,
  formatScheduledPurgeAt,
  getAccountDeletionRequestErrorMessage,
  validateAccountDeletionForm,
} from '@/lib/account-deletion-ui';

type DeletionStage = 'idle' | 'info' | 'confirm' | 'success';

export function AccountDeletionSuccessContent({
  scheduledPurgeAt,
}: {
  scheduledPurgeAt: string | null;
}) {
  const formattedPurgeAt = formatScheduledPurgeAt(scheduledPurgeAt);

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-surface-container-lowest border border-primary rounded-2xl p-5 sm:p-6 shadow-soft space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container text-[11px] font-bold uppercase tracking-wide">
            Deletion request accepted
          </span>
          <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
            Your account is locked
          </h2>
        </div>
        <span
          aria-hidden="true"
          className="w-9 h-9 rounded-full bg-success-container text-on-success-container flex items-center justify-center font-bold shrink-0"
        >
          ✓
        </span>
      </div>

      <p className="type-body-small text-on-surface-variant leading-relaxed">
        Your deletion request was accepted. The account is locked now, you have been signed out,
        and all active sessions have been revoked.
      </p>

      <div className="rounded-xl bg-background border border-outline-variant p-4 space-y-1">
        <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
          Permanent anonymisation and purge scheduled for
        </p>
        <p className="type-title-medium font-bold text-on-surface">
          {formattedPurgeAt ??
            'The scheduled date was not returned. Please check your confirmation email.'}
        </p>
      </div>

      <div className="rounded-xl bg-primary-container border border-outline-variant p-4 space-y-2">
        <p className="text-xs font-bold text-on-primary-container">
          Changed your mind? Restore your account during the grace period.
        </p>
        <p className="text-xs text-on-primary-container leading-relaxed">
          Use your email, 4-digit Customer ID and current password to cancel this request and
          restore access before the scheduled deletion date.
        </p>
        <Link
          href="/auth/restore"
          className="inline-flex items-center justify-center px-4 py-2 rounded-full bg-primary text-on-primary text-xs font-bold hover:brightness-95 active:scale-[0.98] transition-all"
        >
          Restore account
        </Link>
      </div>

      <div className="rounded-xl bg-primary-container border border-outline-variant p-4 space-y-1.5">
        <p className="text-xs font-bold text-on-primary-container">
          Restore your account during the grace period
        </p>
        <p className="text-xs text-on-primary-container leading-relaxed">
          You can cancel this request and restore access to your account at any time during the 30-day
          grace period. Use your email, 4-digit Customer ID and current password to restore access
          before the scheduled deletion date.
        </p>
      </div>

      <p className="text-xs text-on-surface-variant leading-relaxed">
        Required booking, payment and operational records may be retained in line with Good Pets&apos;
        retention requirements. The retention matrix is still being completed, so not every record
        or trace of personal information is guaranteed to be erased after 30 days.
      </p>

      <p className="text-xs text-on-surface-variant leading-relaxed">
        You may close this page. You can restore access from the sign-in page at any time before
        the scheduled deletion date.
      </p>
    </div>
  );
}

export function AccountDeletionInfoContent() {
  return (
    <div className="space-y-5">
      <p
        id="account-deletion-dialog-description"
        className="type-body-medium text-on-surface-variant leading-relaxed"
      >
        Deleting your profile closes your Good Pets customer account and schedules deletion of your
        personal information. Your account becomes inaccessible immediately, but you have 30 days to
        cancel this request and restore access to your account. After the 30-day grace period expires,
        eligible data is permanently purged or anonymised according to the retention policy.
      </p>

      <div className="rounded-xl bg-error-container border border-outline-variant p-4 space-y-2.5">
        <p className="text-xs font-bold text-on-error-container">
          What happens when you continue
        </p>
        <ul className="space-y-1.5 text-xs text-on-error-container leading-relaxed">
          <li>Your account is locked immediately after the request.</li>
          <li>You are signed out and all active sessions are revoked.</li>
          <li>Anonymisation and purge are scheduled 30 days after the request.</li>
          <li>You can cancel the request and restore access during the 30-day grace period.</li>
          <li>If the 30-day grace period expires without cancellation, the account&apos;s eligible data is
          permanently purged or anonymised according to the retention policy.</li>
        </ul>
      </div>

      <div className="rounded-xl bg-background border border-outline-variant p-4 space-y-2">
        <p className="text-xs font-bold text-on-surface">Records that may be retained</p>
        <p className="text-xs text-on-surface-variant leading-relaxed">
          Required booking, payment and operational records may be retained in line with Good Pets&apos;
          retention requirements.
        </p>
        <p className="text-[11px] text-on-surface-variant leading-relaxed">
          The retention matrix is still being completed. After 30 days, not every record or trace
          of personal information is guaranteed to be erased.
        </p>
      </div>

      <p className="text-xs text-on-surface-variant leading-relaxed">
        Continue to confirm your identity with your current password and the word DELETE.
      </p>
    </div>
  );
}

export default function AccountDeletionSection() {
  const [stage, setStage] = useState<DeletionStage>('idle');
  const [currentPassword, setCurrentPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<AccountDeletionFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [scheduledPurgeAt, setScheduledPurgeAt] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const acknowledgementRef = useRef<HTMLInputElement>(null);
  const submitErrorRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const submittingRef = useRef(false);
  const restoreTriggerFocusRef = useRef(false);

  useEffect(() => {
    if (stage === 'info') {
      dialogTitleRef.current?.focus();
    } else if (stage === 'confirm') {
      passwordRef.current?.focus();
    } else if (stage === 'success') {
      successRef.current?.focus();
    } else if (restoreTriggerFocusRef.current) {
      restoreTriggerFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [stage]);

  useEffect(() => {
    if (stage !== 'info' && stage !== 'confirm') return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [stage]);

  useEffect(() => {
    if (submitError) {
      submitErrorRef.current?.focus();
    }
  }, [submitError]);

  const resetForm = () => {
    setCurrentPassword('');
    setConfirmation('');
    setAcknowledged(false);
    setErrors({});
    setSubmitError(null);
  };

  const openDialog = () => {
    restoreTriggerFocusRef.current = false;
    resetForm();
    setStage('info');
  };

  const closeDialog = () => {
    if (submittingRef.current) return;
    restoreTriggerFocusRef.current = true;
    resetForm();
    setStage('idle');
  };

  const goToConfirmation = () => {
    setSubmitError(null);
    setErrors({});
    setStage('confirm');
  };

  const goToInformation = () => {
    if (submittingRef.current) return;
    setSubmitError(null);
    setStage('info');
  };

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (submittingRef.current) return;
      if (stage === 'confirm') {
        goToInformation();
      } else if (stage === 'info') {
        closeDialog();
      }
      return;
    }

    if (event.key !== 'Tab') return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );

    if (focusable.length === 0) {
      event.preventDefault();
      dialogTitleRef.current?.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && (active === first || active === dialogTitleRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || stage === 'success') {
      return;
    }

    setSubmitError(null);
    const validation = validateAccountDeletionForm({
      currentPassword,
      confirmation,
      acknowledged,
    });
    setErrors(validation.errors);

    if (!validation.ok || !validation.payload) {
      if (validation.errors.currentPassword) {
        passwordRef.current?.focus();
      } else if (validation.errors.confirmation) {
        confirmationRef.current?.focus();
      } else if (validation.errors.acknowledgement) {
        acknowledgementRef.current?.focus();
      }
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);

    try {
      const response = await fetch('/api/profile/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validation.payload),
        cache: 'no-store',
      });
      const data: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        setSubmitError(
          getAccountDeletionRequestErrorMessage(
            response.status,
            data,
            response.headers.get('Retry-After')
          )
        );
        return;
      }

      const responseData =
        typeof data === 'object' && data !== null
          ? (data as { success?: unknown; scheduledPurgeAt?: unknown })
          : null;

      if (responseData?.success !== true) {
        setSubmitError(
          'Account deletion could not be confirmed. Please try again or contact support.'
        );
        return;
      }

      const nextScheduledPurgeAt =
        typeof responseData.scheduledPurgeAt === 'string'
          ? responseData.scheduledPurgeAt
          : null;

      setCurrentPassword('');
      setConfirmation('');
      setAcknowledged(false);
      setErrors({});
      setScheduledPurgeAt(nextScheduledPurgeAt);
      setStage('success');
      announceAccountDeletionRequested();
    } catch {
      setSubmitError(
        'Network error while submitting the deletion request. Check your connection and try again.'
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (stage === 'success') {
    return (
      <div ref={successRef} tabIndex={-1} className="focus:outline-none">
        <AccountDeletionSuccessContent scheduledPurgeAt={scheduledPurgeAt} />
      </div>
    );
  }

  const dialogOpen = stage === 'info' || stage === 'confirm';

  return (
    <section
      aria-labelledby="delete-profile-heading"
      className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h2
            id="delete-profile-heading"
            className="type-title-medium sm:type-title-large font-bold text-on-surface"
          >
            Delete profile
          </h2>
          <p className="type-body-small text-on-surface-variant leading-relaxed">
            Close your Good Pets account and schedule deletion of your personal information.
          </p>
        </div>
        <button
          ref={triggerRef}
          type="button"
          onClick={openDialog}
          className="type-label-large inline-flex items-center justify-center px-5 py-3 rounded-full bg-error-container text-on-error-container border border-error font-bold hover:brightness-95 active:scale-[0.98] transition-all shrink-0 cursor-pointer"
        >
          Delete profile
        </button>
      </div>

      {dialogOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[60] bg-on-surface/40 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="account-deletion-dialog-title"
              aria-describedby="account-deletion-dialog-description"
              onKeyDown={handleDialogKeyDown}
              className="w-full sm:max-w-xl max-h-[92dvh] sm:max-h-[85vh] bg-surface-container-lowest border border-outline-variant rounded-t-3xl sm:rounded-3xl shadow-hard flex flex-col focus:outline-none"
            >
              <div className="shrink-0 px-5 sm:px-6 pt-5 pb-4 border-b border-outline-variant space-y-2">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-error-container text-on-error-container text-[11px] font-bold uppercase tracking-wide">
                  {stage === 'info' ? 'Step 1 of 2' : 'Step 2 of 2'}
                </span>
                <h2
                  ref={dialogTitleRef}
                  id="account-deletion-dialog-title"
                  tabIndex={-1}
                  className="type-title-medium sm:type-title-large font-bold text-on-surface focus:outline-none"
                >
                  {stage === 'info'
                    ? 'Before you delete your account'
                    : 'Confirm account deletion'}
                </h2>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-5">
                {stage === 'info' ? (
                  <AccountDeletionInfoContent />
                ) : (
                  <div className="space-y-4">
                    <p
                      id="account-deletion-dialog-description"
                      className="type-body-medium text-on-surface-variant leading-relaxed"
                    >
                      Confirm your identity to lock the account and schedule permanent deletion.
                    </p>

                    <div className="rounded-xl bg-error-container border border-outline-variant p-3.5">
                      <p className="text-xs font-bold text-on-error-container">
                        The account is locked immediately. You can restore it during the 30-day
                        grace period.
                      </p>
                    </div>

                    {submitError && (
                      <div
                        ref={submitErrorRef}
                        tabIndex={-1}
                        role="alert"
                        aria-live="assertive"
                        className="rounded-xl bg-error-container border border-error p-4 text-xs font-semibold text-on-error-container focus:outline-none"
                      >
                        {submitError}
                      </div>
                    )}

                    <form
                      id="account-deletion-form"
                      onSubmit={handleSubmit}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
                          event.preventDefault();
                        }
                      }}
                      className="space-y-4"
                      noValidate
                      aria-busy={submitting}
                    >
                      <div className="space-y-1.5">
                        <label
                          htmlFor="account-deletion-password"
                          className="type-label-medium font-bold text-on-surface block"
                        >
                          Current password
                        </label>
                        <input
                          ref={passwordRef}
                          id="account-deletion-password"
                          name="currentPassword"
                          type="password"
                          autoComplete="current-password"
                          value={currentPassword}
                          disabled={submitting}
                          onChange={(event) => {
                            setCurrentPassword(event.target.value);
                            if (errors.currentPassword) {
                              setErrors((prev) => ({ ...prev, currentPassword: undefined }));
                            }
                          }}
                          aria-invalid={Boolean(errors.currentPassword)}
                          aria-describedby={
                            errors.currentPassword
                              ? 'account-deletion-password-error'
                              : undefined
                          }
                          maxLength={128}
                          required
                          className={`w-full px-4 py-3 rounded-xl bg-surface-container-lowest border text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary disabled:opacity-60 ${
                            errors.currentPassword
                              ? 'border-error ring-1 ring-error'
                              : 'border-outline-variant'
                          }`}
                        />
                        {errors.currentPassword && (
                          <p
                            id="account-deletion-password-error"
                            role="alert"
                            className="text-xs font-semibold text-error"
                          >
                            {errors.currentPassword}
                          </p>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="account-deletion-confirmation"
                          className="type-label-medium font-bold text-on-surface block"
                        >
                          Type DELETE to confirm
                        </label>
                        <input
                          ref={confirmationRef}
                          id="account-deletion-confirmation"
                          name="confirmation"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          value={confirmation}
                          disabled={submitting}
                          onChange={(event) => {
                            setConfirmation(event.target.value);
                            if (errors.confirmation) {
                              setErrors((prev) => ({ ...prev, confirmation: undefined }));
                            }
                          }}
                          aria-invalid={Boolean(errors.confirmation)}
                          aria-describedby={
                            errors.confirmation
                              ? 'account-deletion-confirmation-error'
                              : 'account-deletion-confirmation-hint'
                          }
                          maxLength={16}
                          required
                          placeholder="DELETE"
                          className={`w-full px-4 py-3 rounded-xl bg-surface-container-lowest border text-sm font-mono tracking-widest text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary disabled:opacity-60 ${
                            errors.confirmation
                              ? 'border-error ring-1 ring-error'
                              : 'border-outline-variant'
                          }`}
                        />
                        {errors.confirmation ? (
                          <p
                            id="account-deletion-confirmation-error"
                            role="alert"
                            className="text-xs font-semibold text-error"
                          >
                            {errors.confirmation}
                          </p>
                        ) : (
                          <p
                            id="account-deletion-confirmation-hint"
                            className="text-[11px] text-on-surface-variant"
                          >
                            Type DELETE in uppercase. Typing it does not submit the request.
                          </p>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="account-deletion-acknowledgement"
                          className="flex items-start gap-3 rounded-xl bg-background border border-outline-variant p-3.5 cursor-pointer"
                        >
                          <input
                            ref={acknowledgementRef}
                            id="account-deletion-acknowledgement"
                            name="acknowledgement"
                            type="checkbox"
                            checked={acknowledged}
                            disabled={submitting}
                            onChange={(event) => {
                              setAcknowledged(event.target.checked);
                              if (errors.acknowledgement) {
                                setErrors((prev) => ({
                                  ...prev,
                                  acknowledgement: undefined,
                                }));
                              }
                            }}
                            aria-invalid={Boolean(errors.acknowledgement)}
                            aria-describedby={
                              errors.acknowledgement
                                ? 'account-deletion-acknowledgement-error'
                                : undefined
                            }
                            className="mt-0.5 h-4 w-4 shrink-0 accent-error"
                          />
                          <span className="text-xs text-on-surface leading-relaxed">
                            I understand that my account will be locked immediately, I will be
                            signed out, and I can cancel this request and restore access to my
                            account during the 30-day grace period.
                          </span>
                        </label>
                        {errors.acknowledgement && (
                          <p
                            id="account-deletion-acknowledgement-error"
                            role="alert"
                            className="text-xs font-semibold text-error"
                          >
                            {errors.acknowledgement}
                          </p>
                        )}
                      </div>
                    </form>
                  </div>
                )}
              </div>

              <div className="shrink-0 px-5 sm:px-6 py-4 border-t border-outline-variant flex flex-col sm:flex-row sm:justify-end gap-3">
                {stage === 'info' ? (
                  <>
                    <button
                      type="button"
                      onClick={closeDialog}
                      className="type-label-large w-full sm:w-auto inline-flex items-center justify-center px-5 py-3 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors cursor-pointer"
                    >
                      Go back
                    </button>
                    <button
                      type="button"
                      onClick={goToConfirmation}
                      className="type-label-large w-full sm:w-auto inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all cursor-pointer"
                    >
                      Continue
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={goToInformation}
                      disabled={submitting}
                      className="type-label-large w-full sm:w-auto inline-flex items-center justify-center px-5 py-3 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      form="account-deletion-form"
                      disabled={submitting}
                      className="type-label-large w-full sm:w-auto inline-flex items-center justify-center px-6 py-3 rounded-full bg-error text-on-error border border-error font-bold shadow-soft hover:brightness-105 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {submitting ? 'Deleting account...' : 'Delete my account'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </section>
  );
}
