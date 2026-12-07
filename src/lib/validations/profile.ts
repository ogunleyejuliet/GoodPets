import { z } from 'zod';

export const PROFILE_NAME_MIN_LENGTH = 2;
export const PROFILE_NAME_MAX_LENGTH = 100;

/**
 * Valid Nigerian GSM mobile prefixes (local 11-digit 070/080/081/090/091 or +234 + 10 digits).
 */
const NIGERIAN_LOCAL_PHONE_REGEX = /^0(70|80|81|90|91)\d{8}$/;
const NIGERIAN_E164_PHONE_REGEX = /^\+234(70|80|81|90|91)\d{8}$/;

export type PhoneNormalizationResult =
  | { ok: true; e164: string }
  | { ok: false; error: string };

/**
 * Validates and normalizes a Nigerian phone number into E.164 (+234XXXXXXXXXX).
 * Accepts:
 * - Local Nigerian format: 070..., 080..., 081..., 090..., 091... (11 digits)
 * - International Nigerian format: +234... (10 digits after +234)
 * - Common presentation separators (spaces, hyphens, parentheses)
 * Rejects non-Nigerian country codes, invalid lengths, invalid characters, and empty values.
 */
export function normalizeNigerianPhone(raw: unknown): PhoneNormalizationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Phone number is required.' };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Phone number is required.' };
  }

  // Strip common presentation separators: spaces, hyphens, parentheses
  const compact = trimmed.replace(/[\s()-]+/g, '');

  if (!compact) {
    return { ok: false, error: 'Phone number is required.' };
  }

  // Reject any characters outside digits and an optional leading '+'
  if (!/^\+?\d+$/.test(compact)) {
    return {
      ok: false,
      error: 'Enter a valid Nigerian phone number using digits only (for example, 0803 123 4567 or +234 803 123 4567).',
    };
  }

  if (compact.startsWith('+')) {
    if (!compact.startsWith('+234')) {
      return {
        ok: false,
        error: 'Only Nigerian phone numbers (+234 or 070/080/081/090/091) are supported.',
      };
    }

    if (!NIGERIAN_E164_PHONE_REGEX.test(compact)) {
      return {
        ok: false,
        error: 'Enter a valid Nigerian +234 mobile number with 10 digits after +234 (for example, +2348031234567).',
      };
    }

    return { ok: true, e164: compact };
  }

  // Local Nigerian format: 070/080/081/090/091 + 8 digits = 11 digits total
  if (compact.startsWith('0')) {
    if (!NIGERIAN_LOCAL_PHONE_REGEX.test(compact)) {
      return {
        ok: false,
        error: 'Enter a valid 11-digit Nigerian mobile number starting with 070, 080, 081, 090, or 091.',
      };
    }
    return { ok: true, e164: `+234${compact.slice(1)}` };
  }

  return {
    ok: false,
    error: 'Enter a valid Nigerian phone number starting with 070, 080, 081, 090, 091, or +234.',
  };
}

export function isValidNigerianPhone(raw: unknown): boolean {
  return normalizeNigerianPhone(raw).ok;
}

export const profileNameSchema = z
  .string({ message: 'Full name must be between 2 and 100 characters.' })
  .trim()
  .min(PROFILE_NAME_MIN_LENGTH, 'Full name must be between 2 and 100 characters.')
  .max(PROFILE_NAME_MAX_LENGTH, 'Full name must be between 2 and 100 characters.');

export const nigerianPhoneSchema = z
  .string({ message: 'Phone number is required.' })
  .superRefine((val, ctx) => {
    const res = normalizeNigerianPhone(val);
    if (!res.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: res.error,
      });
    }
  })
  .transform((val) => {
    const res = normalizeNigerianPhone(val);
    if (!res.ok) {
      throw new Error(res.error);
    }
    return res.e164;
  });

export const optionalNigerianPhoneSchema = z
  .union([z.string(), z.null()])
  .superRefine((val, ctx) => {
    if (val === null || val.trim() === '') return;
    const res = normalizeNigerianPhone(val);
    if (!res.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: res.error,
      });
    }
  })
  .transform((val) => {
    if (val === null || val.trim() === '') return null;
    const res = normalizeNigerianPhone(val);
    if (!res.ok) {
      throw new Error(res.error);
    }
    return res.e164;
  })
  .optional();

export const PROTECTED_PROFILE_FIELDS = [
  'id',
  'email',
  'customerId',
  'role',
  'isActive',
  'emailVerified',
  'passwordHash',
  'sessionVersion',
  'deletionRequestedAt',
  'scheduledPurgeAt',
  'anonymizedAt',
  'createdAt',
  'updatedAt',
] as const;

export const profileUpdateSchema = z
  .object({
    name: profileNameSchema,
    phone: optionalNigerianPhoneSchema,
  })
  .strict();

export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;
