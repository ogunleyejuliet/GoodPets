export const ANONYMISED_PET_NAME = 'Anonymised Pet';
export const ANONYMISED_PERSON_NAME = 'Anonymised Person';
export const ANONYMISED_PHONE = '[redacted]';
export const ANONYMISED_SUPPORT_MESSAGE = '[redacted on account deletion]';

export function anonymisedEmailFor(userId: string): string {
  return `deleted-${userId}@anonymized.invalid`;
}
