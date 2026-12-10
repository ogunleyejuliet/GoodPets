'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  validateCustomerId,
  validateEmail,
  validateRequired,
} from '@/lib/auth-validation';

const AUTH_STORAGE_KEY = 'goodpets_customer_session';

interface RestoreUser {
  id: string;
  customerId?: string | null;
  name: string | null;
  email: string;
  role: string;
}

interface RestoreSuccess {
  signedIn: boolean;
  user?: RestoreUser;
}

interface RestoreErrors {
  email?: string;
  customerId?: string;
  currentPassword?: string;
}

function errorMessageForResponse(
  status: number,
  payload: unknown,
  retryAfterSeconds: string | null
): string {
  const data =
    typeof payload === 'object' && payload !== null
      ? (payload as { error?: unknown; code?: unknown })
      : null;
  const serverMessage =
    typeof data?.error === 'string' && data.error.trim().length > 0
      ? data.error.trim()
      : null;
  const code = typeof data?.code === 'string' ? data.code : null;

  if (code === 'GRACE_PERIOD_EXPIRED' || status === 410) {
    return (
      serverMessage ||
      'The deletion grace period has ended. This account can no longer be restored.'
    );
  }

  if (code === 'ACCOUNT_ALREADY_PURGED' || code === 'NO_PENDING_DELETION') {
    return (
      serverMessage ||
      'This account is not awaiting restoration. Please sign in or contact support.'
    );
  }

  if (status === 401) {
    return 'Invalid email, Customer ID, or password.';
  }

  if (status === 400) {
    return serverMessage || 'Check your email, Customer ID and password, then try again.';
  }

  if (status === 429) {
    const seconds = Number.parseInt(retryAfterSeconds ?? '', 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      const minutes = Math.max(1, Math.ceil(seconds / 60));
      return `Too many restoration attempts. Try again in about ${minutes} minute${
        minutes === 1 ? '' : 's'
      }.`;
    }
    return 'Too many restoration attempts. Please try again later.';
  }

  if (status === 503) {
    return 'Account restoration is temporarily unavailable. Please try again shortly.';
  }

  if (status >= 500) {
    return 'Your account could not be restored right now. Please try again.';
  }

  return serverMessage || 'Your account could not be restored. Please try again.';
}

export default function RestoreAccountPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<RestoreErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<RestoreSuccess | null>(null);

  const clearError = (field: keyof RestoreErrors) => {
    setErrors((previous) => ({ ...previous, [field]: undefined }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setServerError(null);

    const nextErrors: RestoreErrors = {};
    const emailError = validateEmail(email);
    const customerIdError = validateCustomerId(customerId);
    const passwordError = validateRequired(currentPassword);

    if (emailError) nextErrors.email = emailError;
    if (customerIdError) nextErrors.customerId = customerIdError;
    if (passwordError) nextErrors.currentPassword = passwordError;

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    setErrors({});
    setLoading(true);

    try {
      const response = await fetch('/api/auth/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          customerId: customerId.trim(),
          currentPassword,
        }),
      });
      const data: unknown = await response.json().catch(() => null);
      const responseData =
        typeof data === 'object' && data !== null
          ? (data as {
              success?: unknown;
              signedIn?: unknown;
              user?: unknown;
            })
          : null;

      if (!response.ok || responseData?.success !== true) {
        setServerError(
          errorMessageForResponse(
            response.status,
            data,
            response.headers.get('Retry-After')
          )
        );
        return;
      }

      const user = responseData.user as RestoreUser | undefined;
      const signedIn = responseData.signedIn === true;

      if (signedIn && user) {
        try {
          sessionStorage.setItem(
            AUTH_STORAGE_KEY,
            JSON.stringify({
              id: user.id,
              customerId: user.customerId,
              name: user.name || user.email.split('@')[0],
              email: user.email,
              role: user.role,
            })
          );
        } catch {
          // The server session remains valid even if local UI caching is unavailable.
        }
      }

      setCurrentPassword('');
      setSuccess({ signedIn, user });
    } catch {
      setServerError(
        'Unable to connect to the server. Check your connection and try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <main className="min-h-[calc(100dvh-5rem)] bg-background px-4 py-10 sm:py-16">
        <div
          role="status"
          aria-live="polite"
          className="mx-auto max-w-lg rounded-3xl border border-primary bg-surface-container-lowest p-6 sm:p-8 shadow-soft space-y-5"
        >
          <span className="inline-flex items-center rounded-full bg-success-container px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-on-success-container">
            Account restored
          </span>
          <div className="space-y-2">
            <h1 className="type-title-large font-bold text-on-surface">
              Welcome back
            </h1>
            <p className="type-body-medium text-on-surface-variant leading-relaxed">
              Your deletion request has been cancelled and your Good Pets account is active
              again. Your profile, pets, bookings and payment records have been kept.
            </p>
          </div>
          {success.signedIn ? (
            <button
              type="button"
              onClick={() => router.push('/dashboard')}
              className="type-label-large inline-flex w-full items-center justify-center rounded-full bg-primary px-5 py-3 font-bold text-on-primary hover:brightness-105 active:scale-[0.98] transition-all cursor-pointer"
            >
              Continue to dashboard
            </button>
          ) : (
            <Link
              href="/auth?mode=login"
              className="type-label-large inline-flex w-full items-center justify-center rounded-full bg-primary px-5 py-3 font-bold text-on-primary hover:brightness-105 active:scale-[0.98] transition-all"
            >
              Sign in
            </Link>
          )}
        </div>
      </main>
    );
  }

  const inputClassName = (hasError: boolean) =>
    `w-full rounded-xl border bg-background px-4 py-3 text-sm text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
      hasError ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
    }`;

  return (
    <main className="min-h-[calc(100dvh-5rem)] bg-background px-4 py-10 sm:py-16">
      <div className="mx-auto max-w-lg rounded-3xl border border-outline-variant bg-surface-container-lowest p-6 sm:p-8 shadow-soft space-y-6">
        <div className="space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-primary">
            Restore account
          </p>
          <h1 className="type-title-large font-bold text-on-surface">
            Cancel your deletion request
          </h1>
          <p className="type-body-small text-on-surface-variant leading-relaxed">
            You can restore access only during the 30-day grace period. Confirm your
            identity with the email, 4-digit Customer ID and current password used for
            your account.
          </p>
        </div>

        <div className="rounded-xl border border-outline-variant bg-background p-4 text-xs leading-relaxed text-on-surface-variant">
          Restoration ends when permanent deletion begins. If the grace period has
          expired, this form cannot restore the account.
        </div>

        {serverError && (
          <div
            role="alert"
            aria-live="assertive"
            className="rounded-xl border border-error bg-error-container p-4 text-xs font-semibold text-on-error-container"
          >
            {serverError}
          </div>
        )}

        <form noValidate onSubmit={handleSubmit} className="space-y-4" aria-busy={loading}>
          <div className="space-y-1.5">
            <label htmlFor="restore-email" className="block type-label-medium font-bold text-on-surface">
              Email address
            </label>
            <input
              id="restore-email"
              type="email"
              autoComplete="email"
              value={email}
              disabled={loading}
              onChange={(event) => {
                setEmail(event.target.value);
                if (errors.email) clearError('email');
              }}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? 'restore-email-error' : undefined}
              className={inputClassName(Boolean(errors.email))}
              maxLength={254}
              required
            />
            {errors.email && (
              <p id="restore-email-error" role="alert" className="text-xs font-semibold text-error">
                {errors.email}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="restore-customer-id"
              className="block type-label-medium font-bold text-on-surface"
            >
              4-digit Customer ID
            </label>
            <input
              id="restore-customer-id"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={customerId}
              disabled={loading}
              onChange={(event) => {
                const nextValue = event.target.value.replace(/\D/g, '').slice(0, 4);
                setCustomerId(nextValue);
                if (errors.customerId) clearError('customerId');
              }}
              aria-invalid={Boolean(errors.customerId)}
              aria-describedby={errors.customerId ? 'restore-customer-id-error' : undefined}
              className={inputClassName(Boolean(errors.customerId))}
              maxLength={4}
              required
            />
            {errors.customerId && (
              <p
                id="restore-customer-id-error"
                role="alert"
                className="text-xs font-semibold text-error"
              >
                {errors.customerId}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="restore-password"
              className="block type-label-medium font-bold text-on-surface"
            >
              Current password
            </label>
            <div className="relative">
              <input
                id="restore-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={currentPassword}
                disabled={loading}
                onChange={(event) => {
                  setCurrentPassword(event.target.value);
                  if (errors.currentPassword) clearError('currentPassword');
                }}
                aria-invalid={Boolean(errors.currentPassword)}
                aria-describedby={errors.currentPassword ? 'restore-password-error' : undefined}
                className={`${inputClassName(Boolean(errors.currentPassword))} pr-16`}
                maxLength={128}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((previous) => !previous)}
                disabled={loading}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-primary hover:underline disabled:opacity-60 cursor-pointer"
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {errors.currentPassword && (
              <p
                id="restore-password-error"
                role="alert"
                className="text-xs font-semibold text-error"
              >
                {errors.currentPassword}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="type-label-large inline-flex w-full items-center justify-center rounded-full bg-primary px-5 py-3 font-bold text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {loading ? 'Restoring account...' : 'Restore account'}
          </button>
        </form>

        <p className="text-center text-xs text-on-surface-variant">
          Do not want to restore?{' '}
          <Link href="/auth?mode=login" className="font-bold text-primary hover:underline">
            Return to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
