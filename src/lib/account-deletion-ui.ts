import { customerAccountDeletionSchema } from '@/lib/validations/account-deletion';

export const ACCOUNT_DELETION_LOCK_EVENT = 'goodpets:account-deletion-requested';

export interface AccountDeletionFormInput {
  currentPassword: string;
  confirmation: string;
  acknowledged: boolean;
}

export interface AccountDeletionFormErrors {
  currentPassword?: string;
  confirmation?: string;
  acknowledgement?: string;
}

export interface AccountDeletionValidationResult {
  ok: boolean;
  errors: AccountDeletionFormErrors;
  payload?: {
    currentPassword: string;
    confirmation: string;
  };
}

export function validateAccountDeletionForm(
  input: AccountDeletionFormInput
): AccountDeletionValidationResult {
  const errors: AccountDeletionFormErrors = {};
  const parsed = customerAccountDeletionSchema.safeParse({
    currentPassword: input.currentPassword,
    confirmation: input.confirmation,
  });

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === 'currentPassword' && !errors.currentPassword) {
        errors.currentPassword = issue.message;
      } else if (field === 'confirmation' && !errors.confirmation) {
        errors.confirmation = issue.message;
      }
    }
  }

  if (!input.acknowledged) {
    errors.acknowledgement =
      'Confirm that you understand the account will be locked immediately and can be restored only during the 30-day grace period.';
  }

  const ok = Object.keys(errors).length === 0 && parsed.success;
  return {
    ok,
    errors,
    payload: ok && parsed.success ? parsed.data : undefined,
  };
}

export function formatScheduledPurgeAt(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);

  return `${formatted} (Africa/Lagos)`;
}

function readSafeServerMessage(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }

  const message = (payload as { error?: unknown }).error;
  if (typeof message !== 'string') {
    return null;
  }

  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 240) {
    return null;
  }

  return trimmed;
}

export function getAccountDeletionRequestErrorMessage(
  status: number,
  payload: unknown,
  retryAfterSeconds?: string | null
): string {
  if (status === 400) {
    return (
      readSafeServerMessage(payload) ||
      'Check your current password and type DELETE exactly, then try again.'
    );
  }

  if (status === 401) {
    return 'Your session has expired. Sign in again to request account deletion.';
  }

  if (status === 403) {
    return (
      readSafeServerMessage(payload) ||
      'You are not authorized to request account deletion for this account.'
    );
  }

  if (status === 429) {
    const seconds = Number.parseInt(retryAfterSeconds ?? '', 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      const minutes = Math.max(1, Math.ceil(seconds / 60));
      return `Too many account deletion requests. Try again in about ${minutes} minute${
        minutes === 1 ? '' : 's'
      }.`;
    }
    return 'Too many account deletion requests. Please try again later.';
  }

  if (status === 503) {
    return 'Account deletion is temporarily unavailable. Please try again shortly.';
  }

  if (status >= 500) {
    return 'Account deletion could not be completed right now. Please try again.';
  }

  return (
    readSafeServerMessage(payload) ||
    'Account deletion could not be completed. Please check your details and try again.'
  );
}

export function announceAccountDeletionRequested(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ACCOUNT_DELETION_LOCK_EVENT));
  }
}
