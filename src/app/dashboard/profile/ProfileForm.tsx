'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useToast } from '@/app/ToastProvider';
import { useCustomerSession } from '@/stores/customer-session';
import {
  normalizeNigerianPhone,
  profileNameSchema,
} from '@/lib/validations/profile';
import AccountDeletionSection from './AccountDeletionSection';

interface ProfileRecord {
  id: string;
  customerId: string | null;
  name: string | null;
  email: string;
  phone: string | null;
  createdAt: string;
}

export default function ProfileForm({ returnUrl }: { returnUrl: string | null }) {
  const router = useRouter();
  const { showToast } = useToast();
  const updateProfile = useCustomerSession((state) => state.updateProfile);
  const clearSession = useCustomerSession((state) => state.clearSession);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileRecord | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; phone?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/profile', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        clearSession();
        router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fprofile');
        return;
      }
      if (!res.ok || !data?.success || !data?.profile) {
        setLoadError(data?.error || 'Unable to load your profile right now.');
        return;
      }
      setProfile(data.profile);
      setName(data.profile.name ?? '');
      setPhone(data.profile.phone ?? '');
      updateProfile({ name: data.profile.name, phone: data.profile.phone });
    } catch {
      setLoadError('Network error while loading your profile. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [clearSession, router, updateProfile]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const nextErrors: { name?: string; phone?: string } = {};
    const nameParsed = profileNameSchema.safeParse(name);
    if (!nameParsed.success) {
      nextErrors.name = nameParsed.error.issues[0]?.message || 'Enter a valid name.';
    }

    let normalizedPhoneToSave: string | null = null;
    if (phone.trim() !== '') {
      const phoneParsed = normalizeNigerianPhone(phone);
      if (!phoneParsed.ok) {
        nextErrors.phone = phoneParsed.error;
      } else {
        normalizedPhoneToSave = phoneParsed.e164;
      }
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !nameParsed.success) {
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nameParsed.data,
          phone: normalizedPhoneToSave,
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        clearSession();
        router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fprofile');
        return;
      }
      if (!res.ok || !data?.success || !data?.profile) {
        if (data?.fieldErrors) {
          setFieldErrors(data.fieldErrors);
        }
        setSubmitError(data?.error || 'Could not save your profile changes.');
        return;
      }

      setProfile(data.profile);
      setName(data.profile.name ?? '');
      setPhone(data.profile.phone ?? '');
      updateProfile({ name: data.profile.name, phone: data.profile.phone });
      setFieldErrors({});
      showToast(
        data.profile.phone
          ? `Profile saved. Your contact number is stored as ${data.profile.phone}.`
          : 'Profile saved.',
        {
          action: returnUrl ? { label: 'Continue Booking →', href: returnUrl } : undefined,
        }
      );
      router.refresh();
    } catch {
      setSubmitError('Network error while saving your profile. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <span className="text-xs font-semibold uppercase tracking-wider text-primary block">
            Customer Account
          </span>
          <h1 className="type-headline-small sm:type-headline-medium font-bold text-on-surface">
            My Profile
          </h1>
          <p className="type-body-medium text-on-surface-variant">
            Keep your contact name and Nigerian phone number up to date for desk check-in and booking updates.
          </p>
        </div>
        {returnUrl && (
          <Link
            href={returnUrl}
            className="type-label-large inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors shrink-0"
          >
            ← Return to Booking
          </Link>
        )}
      </section>

      {loading ? (
        <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-6 shadow-soft space-y-4">
          <div className="h-5 w-40 rounded-lg bg-surface-container animate-pulse" />
          <div className="h-12 w-full rounded-xl bg-background animate-pulse" />
          <div className="h-12 w-full rounded-xl bg-background animate-pulse" />
        </div>
      ) : loadError ? (
        <div className="bg-error-container border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs font-semibold text-on-error-container">{loadError}</p>
          <button
            type="button"
            onClick={() => void loadProfile()}
            className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : profile ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Editable Details Form */}
          <section className="xl:col-span-7 bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-5">
            <div className="pb-3 border-b border-outline-variant">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Contact Information
              </h2>
              <p className="type-body-small text-on-surface-variant mt-0.5">
                Nigerian local numbers (070, 080, 081, 090, 091) are automatically normalized to +234 format.
              </p>
            </div>

            {submitError && (
              <div
                role="alert"
                className="rounded-xl bg-error-container border border-outline-variant p-4 text-xs font-semibold text-on-error-container"
              >
                {submitError}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <label htmlFor="profile-name" className="type-label-medium font-bold text-on-surface block">
                  Full Name
                </label>
                <input
                  id="profile-name"
                  name="name"
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }));
                  }}
                  minLength={2}
                  maxLength={100}
                  required
                  placeholder="Enter your name"
                  className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
                />
                {fieldErrors.name ? (
                  <p className="text-xs font-semibold text-error">{fieldErrors.name}</p>
                ) : (
                  <p className="text-[11px] text-on-surface-variant">
                    Must be between 2 and 100 characters.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="profile-phone" className="type-label-medium font-bold text-on-surface block">
                  Nigerian Phone Number (optional)
                </label>
                <input
                  id="profile-phone"
                  name="phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    if (fieldErrors.phone) setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                  }}
                  placeholder="e.g. 0803 123 4567 or +234 803 123 4567"
                  className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
                />
                {fieldErrors.phone ? (
                  <p className="text-xs font-semibold text-error">{fieldErrors.phone}</p>
                ) : (
                  <p className="text-[11px] text-on-surface-variant">
                    Optional. Nigerian numbers only (070, 080, 081, 090, 091, or +234). Leave blank if you prefer not to add one.
                  </p>
                )}
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={saving}
                  className="type-label-large inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  {saving ? 'Saving Changes...' : 'Save Profile'}
                </button>
                {returnUrl && profile.phone && (
                  <Link
                    href={returnUrl}
                    className="type-label-large inline-flex items-center justify-center px-5 py-3 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors"
                  >
                    Return to Booking
                  </Link>
                )}
              </div>
            </form>
          </section>

          {/* Read-Only Account Identity */}
          <section className="xl:col-span-5 bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="pb-3 border-b border-outline-variant">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Account Identity
              </h2>
              <p className="type-body-small text-on-surface-variant mt-0.5">
                These account identifiers are managed by Good Pets and are read-only.
              </p>
            </div>

            <dl className="divide-y divide-outline-variant text-xs">
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Customer ID</dt>
                <dd className="font-mono font-bold text-primary text-right">
                  {profile.customerId ? `#${profile.customerId}` : 'Not assigned'}
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-on-surface-variant font-medium shrink-0">Email Address</dt>
                <dd className="font-semibold text-on-surface text-right break-all min-w-0">
                  {profile.email}
                </dd>
              </div>
            </dl>
            <p className="text-[11px] text-on-surface-variant leading-relaxed bg-background border border-outline-variant rounded-xl p-3">
              Email changes are not supported in Version One. Front desk staff can still locate your bookings using your name or phone number.
            </p>
          </section>
          </div>

          <AccountDeletionSection />
        </div>
      ) : null}
    </div>
  );
}
