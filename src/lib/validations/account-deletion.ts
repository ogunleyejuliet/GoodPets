import { z } from 'zod';

export const ACCOUNT_DELETION_CONFIRMATION_PHRASE = 'DELETE';
export const MANAGER_DELETION_REASON_MIN_LENGTH = 10;
export const MANAGER_DELETION_REASON_MAX_LENGTH = 500;

export const PROTECTED_DELETION_REQUEST_FIELDS = [
  'id',
  'userId',
  'customerId',
  'targetUserId',
  'actorId',
  'actorRole',
  'role',
  'isActive',
  'email',
  'emailVerified',
  'sessionVersion',
  'deletionRequestedAt',
  'scheduledPurgeAt',
  'anonymizedAt',
  'createdAt',
  'updatedAt',
] as const;

export const customerAccountDeletionSchema = z
  .object({
    currentPassword: z
      .string({ message: 'Current password is required.' })
      .max(128, 'Password cannot exceed 128 characters.')
      .transform((val) => val.trim())
      .refine((val) => val.length > 0, {
        message: 'Current password is required.',
      }),
    confirmation: z
      .string({ message: 'Type DELETE to confirm account deletion.' })
      .trim()
      .refine((val) => val === ACCOUNT_DELETION_CONFIRMATION_PHRASE, {
        message: 'Type DELETE exactly to confirm permanent account deletion.',
      }),
  })
  .strict();

export const customerAccountRestoreSchema = z
  .object({
    email: z
      .string({ message: 'A valid email address is required.' })
      .trim()
      .toLowerCase()
      .max(254, 'Email address is too long.')
      .email('A valid email address is required.'),
    customerId: z
      .string({ message: 'A 4-digit Customer ID is required.' })
      .trim()
      .regex(/^\d{4}$/, 'A 4-digit Customer ID is required.'),
    currentPassword: z
      .string({ message: 'Current password is required.' })
      .max(128, 'Password cannot exceed 128 characters.')
      .transform((val) => val.trim())
      .refine((val) => val.length > 0, {
        message: 'Current password is required.',
      }),
  })
  .strict();

export const managerCustomerDeletionSchema = z
  .object({
    targetUserId: z
      .string({ message: 'Valid customer identifier is required.' })
      .trim()
      .min(1, 'Valid customer identifier is required.')
      .max(64, 'Customer identifier is invalid.'),
    reason: z
      .string({
        message: `Reason is required and must be at least ${MANAGER_DELETION_REASON_MIN_LENGTH} characters.`,
      })
      .trim()
      .min(
        MANAGER_DELETION_REASON_MIN_LENGTH,
        `Reason must be at least ${MANAGER_DELETION_REASON_MIN_LENGTH} characters.`
      )
      .max(
        MANAGER_DELETION_REASON_MAX_LENGTH,
        `Reason cannot exceed ${MANAGER_DELETION_REASON_MAX_LENGTH} characters.`
      ),
  })
  .strict();

export type CustomerAccountDeletionInput = z.infer<typeof customerAccountDeletionSchema>;
export type CustomerAccountRestoreInput = z.infer<typeof customerAccountRestoreSchema>;
export type ManagerCustomerDeletionInput = z.infer<typeof managerCustomerDeletionSchema>;

/**
 * Strips control characters, email addresses, and phone numbers from manager-supplied
 * audit notes so immutable AuditEvent records never retain personal contact details.
 */
export function sanitizeAuditReason(rawReason: string): string {
  const collapsed = rawReason
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return collapsed
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/(?:\+?\d[\d\s()-]{6,}\d)/g, '[redacted-phone]')
    .slice(0, MANAGER_DELETION_REASON_MAX_LENGTH);
}
