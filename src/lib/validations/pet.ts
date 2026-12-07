import { z } from 'zod';
import { calculateDogSizeTier, SizeTier, Species } from '@/lib/pricing';

export const PET_NAME_MIN_LENGTH = 1;
export const PET_NAME_MAX_LENGTH = 50;
export const PET_BREED_MAX_LENGTH = 50;
export const PET_CARE_NOTES_MAX_LENGTH = 500;
export const MIN_PET_WEIGHT_KG = 0.5;
export const MAX_PET_WEIGHT_KG = 120;

export const DOG_VACCINATION_REMINDER =
  'Dogs must have up-to-date DHPP vaccination. Please bring valid veterinary vaccination evidence in person at check-in.';

export const CAT_VACCINATION_REMINDER =
  'Cats must have up-to-date FVRCP vaccination. Please bring valid veterinary vaccination evidence in person at check-in.';

export const VACCINATION_REMINDERS = {
  DOG: DOG_VACCINATION_REMINDER,
  CAT: CAT_VACCINATION_REMINDER,
} as const;

export const PROTECTED_PET_FIELDS = [
  'id',
  'ownerId',
  'archivedAt',
  'createdAt',
  'updatedAt',
] as const;

/**
 * Validates and normalizes optional pet weight in kg:
 * - When omitted, null, or empty string -> returns null.
 * - When supplied -> must be a finite number between 0.5 and 120 kg inclusive, with at most 1 decimal place.
 */
export function parseOptionalPetWeight(raw: unknown):
  | { ok: true; value: number | null }
  | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }

  if (typeof raw === 'string' && raw.trim() === '') {
    return { ok: true, value: null };
  }

  if (typeof raw === 'boolean' || (typeof raw !== 'number' && typeof raw !== 'string')) {
    return {
      ok: false,
      error: 'Weight must be a valid number between 0.5 and 120 kg (up to 1 decimal place).',
    };
  }

  const rawString = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!/^\d+(\.\d+)?$/.test(rawString)) {
    return {
      ok: false,
      error: 'Weight must be a valid number between 0.5 and 120 kg (up to 1 decimal place).',
    };
  }

  const num = Number(rawString);
  if (!Number.isFinite(num) || num < MIN_PET_WEIGHT_KG || num > MAX_PET_WEIGHT_KG) {
    return {
      ok: false,
      error: `Weight must be between ${MIN_PET_WEIGHT_KG} and ${MAX_PET_WEIGHT_KG} kg.`,
    };
  }

  // Enforce at most 1 decimal place
  const scaled = Math.round(num * 10);
  if (Math.abs(num * 10 - scaled) > 1e-6) {
    return {
      ok: false,
      error: 'Weight must have at most one decimal place (for example, 12.5).',
    };
  }

  return { ok: true, value: scaled / 10 };
}

const petNameSchema = z
  .string({ message: 'Pet name is required.' })
  .trim()
  .min(PET_NAME_MIN_LENGTH, 'Pet name is required.')
  .max(PET_NAME_MAX_LENGTH, 'Pet name cannot exceed 50 characters.');

const petSpeciesSchema = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim().toUpperCase() : val),
  z.enum(['DOG', 'CAT'], {
    message: 'Species must be either DOG or CAT.',
  })
);

const petBreedSchema = z
  .union([z.string(), z.null()])
  .transform((val) => {
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  })
  .refine((val) => val === null || val.length <= PET_BREED_MAX_LENGTH, {
    message: 'Breed cannot exceed 50 characters.',
  })
  .optional();

const petCareNotesSchema = z
  .union([z.string(), z.null()])
  .transform((val) => {
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  })
  .refine((val) => val === null || val.length <= PET_CARE_NOTES_MAX_LENGTH, {
    message: 'Care notes cannot exceed 500 characters.',
  })
  .optional();

const petWeightOptionalSchema = z
  .union([z.number(), z.string(), z.null()])
  .superRefine((val, ctx) => {
    const res = parseOptionalPetWeight(val);
    if (!res.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: res.error,
      });
    }
  })
  .transform((val) => {
    const res = parseOptionalPetWeight(val);
    if (!res.ok) {
      throw new Error(res.error);
    }
    return res.value;
  })
  .optional();

export const petCreateSchema = z
  .object({
    name: petNameSchema,
    species: petSpeciesSchema,
    breed: petBreedSchema,
    weightKg: petWeightOptionalSchema,
    careNotes: petCareNotesSchema,
  })
  .strict();

export const petUpdateSchema = z
  .object({
    name: petNameSchema.optional(),
    species: petSpeciesSchema.optional(),
    breed: petBreedSchema,
    weightKg: petWeightOptionalSchema,
    careNotes: petCareNotesSchema,
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.species !== undefined ||
      data.breed !== undefined ||
      data.weightKg !== undefined ||
      data.careNotes !== undefined,
    { message: 'At least one pet field must be provided for update.' }
  );

export type PetCreateInput = z.infer<typeof petCreateSchema>;
export type PetUpdateInput = z.infer<typeof petUpdateSchema>;

export interface SerializedPet {
  id: string;
  ownerId: string;
  name: string;
  species: Species;
  breed: string | null;
  weightKg: number | null;
  sizeTier: SizeTier | null;
  careNotes: string | null;
  archivedAt: string | null;
  hasBookings: boolean;
  createdAt: string;
  updatedAt: string;
}

export function serializePetRecord(
  pet: {
    id: string;
    ownerId: string;
    name: string;
    species: string;
    breed: string | null;
    weightKg: unknown;
    careNotes: string | null;
    archivedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    _count?: { bookings?: number };
  },
  hasBookingsOverride?: boolean
): SerializedPet {
  const numericWeight = pet.weightKg !== null && pet.weightKg !== undefined ? Number(pet.weightKg) : null;
  const species = pet.species as Species;
  const sizeTier = species === 'DOG' ? calculateDogSizeTier(numericWeight) : null;
  const hasBookings =
    typeof hasBookingsOverride === 'boolean'
      ? hasBookingsOverride
      : Boolean(pet._count?.bookings && pet._count.bookings > 0);

  return {
    id: pet.id,
    ownerId: pet.ownerId,
    name: pet.name,
    species,
    breed: pet.breed,
    weightKg: numericWeight,
    sizeTier,
    careNotes: pet.careNotes,
    archivedAt: pet.archivedAt?.toISOString() ?? null,
    hasBookings,
    createdAt: pet.createdAt.toISOString(),
    updatedAt: pet.updatedAt.toISOString(),
  };
}
