'use client';

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useToast } from '@/app/ToastProvider';
import { calculateDogSizeTier } from '@/lib/pricing';
import {
  DOG_VACCINATION_REMINDER,
  CAT_VACCINATION_REMINDER,
  MIN_PET_WEIGHT_KG,
  MAX_PET_WEIGHT_KG,
  parseOptionalPetWeight,
  petCreateSchema,
  petUpdateSchema,
  SerializedPet,
} from '@/lib/validations/pet';

type FormMode = 'closed' | 'add' | 'edit';

export default function PetsManager({
  initialEditPetId,
  returnUrl,
}: {
  initialEditPetId: string | null;
  returnUrl: string | null;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pets, setPets] = useState<SerializedPet[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [formMode, setFormMode] = useState<FormMode>('closed');
  const [editingPet, setEditingPet] = useState<SerializedPet | null>(null);
  const [didHandleInitialEdit, setDidHandleInitialEdit] = useState(false);

  const [name, setName] = useState('');
  const [species, setSpecies] = useState<'DOG' | 'CAT'>('DOG');
  const [breed, setBreed] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [careNotes, setCareNotes] = useState('');

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);

  const fetchPets = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/pets?includeArchived=true', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fpets');
        return;
      }
      if (!res.ok || !data?.success || !Array.isArray(data?.pets)) {
        setLoadError(data?.error || 'Unable to load your pets right now.');
        return;
      }
      setPets(data.pets);
    } catch {
      setLoadError('Network error while loading your pets. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void fetchPets();
  }, [fetchPets]);

  const openAddForm = () => {
    setFormMode('add');
    setEditingPet(null);
    setName('');
    setSpecies('DOG');
    setBreed('');
    setWeightKg('');
    setCareNotes('');
    setFormError(null);
    setActionError(null);
  };

  const openEditForm = useCallback((pet: SerializedPet) => {
    setFormMode('edit');
    setEditingPet(pet);
    setName(pet.name);
    setSpecies(pet.species);
    setBreed(pet.breed ?? '');
    setWeightKg(pet.weightKg !== null ? String(pet.weightKg) : '');
    setCareNotes(pet.careNotes ?? '');
    setFormError(null);
    setActionError(null);
  }, []);

  useEffect(() => {
    if (!loading && !didHandleInitialEdit && initialEditPetId && pets.length > 0) {
      const match = pets.find((p) => p.id === initialEditPetId);
      if (match) {
        openEditForm(match);
      }
      setDidHandleInitialEdit(true);
    }
  }, [loading, didHandleInitialEdit, initialEditPetId, pets, openEditForm]);

  const closeForm = () => {
    setFormMode('closed');
    setEditingPet(null);
    setFormError(null);
  };

  const activePets = useMemo(() => pets.filter((p) => !p.archivedAt), [pets]);
  const archivedPets = useMemo(() => pets.filter((p) => Boolean(p.archivedAt)), [pets]);

  const previewWeightResult = useMemo(() => parseOptionalPetWeight(weightKg), [weightKg]);
  const previewDogTier = useMemo(() => {
    if (species !== 'DOG' || !previewWeightResult.ok) return null;
    return calculateDogSizeTier(previewWeightResult.value);
  }, [species, previewWeightResult]);

  const handleSavePet = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setActionError(null);

    const weightCheck = parseOptionalPetWeight(weightKg);
    if (!weightCheck.ok) {
      setFormError(weightCheck.error);
      return;
    }

    if (formMode === 'add') {
      const candidate = {
        name,
        species,
        breed: breed.trim() || null,
        weightKg: weightCheck.value,
        careNotes: careNotes.trim() || null,
      };
      const parsed = petCreateSchema.safeParse(candidate);
      if (!parsed.success) {
        setFormError(parsed.error.issues[0]?.message || 'Invalid pet details.');
        return;
      }

      setSaving(true);
      try {
        const res = await fetch('/api/pets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed.data),
        });
        const data = await res.json().catch(() => null);
        if (res.status === 401) {
          router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fpets');
          return;
        }
        if (!res.ok || !data?.success) {
          setFormError(data?.error || 'Could not add pet profile.');
          return;
        }
        closeForm();
        showToast(`${data.pet.name} has been added to your pets.`, {
          action: returnUrl ? { label: 'Return to Booking →', href: returnUrl } : undefined,
        });
        await fetchPets();
        router.refresh();
      } catch {
        setFormError('Network error while adding pet. Please try again.');
      } finally {
        setSaving(false);
      }
      return;
    }

    if (formMode === 'edit' && editingPet) {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        breed: breed.trim() ? breed.trim() : null,
        weightKg: weightCheck.value,
        careNotes: careNotes.trim() ? careNotes.trim() : null,
      };
      if (!editingPet.hasBookings) {
        payload.species = species;
      }

      const parsed = petUpdateSchema.safeParse(payload);
      if (!parsed.success) {
        setFormError(parsed.error.issues[0]?.message || 'Invalid pet details.');
        return;
      }

      setSaving(true);
      try {
        const res = await fetch(`/api/pets/${encodeURIComponent(editingPet.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed.data),
        });
        const data = await res.json().catch(() => null);
        if (res.status === 401) {
          router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fpets');
          return;
        }
        if (!res.ok || !data?.success) {
          setFormError(data?.error || 'Could not update pet profile.');
          return;
        }
        closeForm();
        showToast(`${data.pet.name}'s profile has been updated.`, {
          action: returnUrl ? { label: 'Return to Booking →', href: returnUrl } : undefined,
        });
        await fetchPets();
        router.refresh();
      } catch {
        setFormError('Network error while updating pet. Please try again.');
      } finally {
        setSaving(false);
      }
    }
  };

  const handleArchiveToggle = async (pet: SerializedPet, action: 'archive' | 'unarchive') => {
    setActionError(null);
    setArchivingId(pet.id);
    try {
      const res = await fetch(`/api/pets/${encodeURIComponent(pet.id)}/${action}`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push('/auth?mode=login&returnUrl=%2Fdashboard%2Fpets');
        return;
      }
      if (!res.ok || !data?.success) {
        setActionError(data?.error || `Unable to ${action} ${pet.name}.`);
        return;
      }
      setConfirmArchiveId(null);
      if (editingPet?.id === pet.id) {
        closeForm();
      }
      showToast(
        action === 'archive'
          ? `${pet.name} has been archived and will no longer appear for new bookings. Past booking records remain intact.`
          : `${pet.name} has been restored to your active pets and can now be selected for bookings.`,
        action === 'archive'
          ? {
              action: {
                label: 'Undo',
                onClick: () => void handleArchiveToggle(pet, 'unarchive'),
              },
            }
          : {
              action: returnUrl
                ? { label: 'Return to Booking →', href: returnUrl }
                : undefined,
            }
      );
      await fetchPets();
      router.refresh();
    } catch {
      setActionError(`Network error while trying to ${action} ${pet.name}. Please try again.`);
    } finally {
      setArchivingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <span className="text-xs font-semibold uppercase tracking-wider text-primary block">
            Pet Profiles
          </span>
          <h1 className="type-headline-small sm:type-headline-medium font-bold text-on-surface">
            My Pets
          </h1>
          <p className="type-body-medium text-on-surface-variant">
            Manage your registered dogs and cats, update weights for grooming tiers, or archive pets not currently booking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {returnUrl && (
            <Link
              href={returnUrl}
              className="type-label-large inline-flex items-center justify-center px-5 py-2.5 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background transition-colors"
            >
              ← Return to Booking
            </Link>
          )}
          {formMode === 'closed' && (
            <button
              type="button"
              onClick={openAddForm}
              className="type-label-large inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all cursor-pointer"
            >
              <span>+ Add Pet</span>
            </button>
          )}
        </div>
      </section>

      {/* Inline Error Alert */}
      {actionError && (
        <div
          role="alert"
          className="rounded-2xl bg-error-container border border-outline-variant p-4 text-xs font-semibold text-on-error-container shadow-soft"
        >
          {actionError}
        </div>
      )}

      {/* Add / Edit Pet Form */}
      {formMode !== 'closed' && (
        <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-5">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-outline-variant">
            <div>
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                {formMode === 'add' ? 'Add a New Pet' : `Edit ${editingPet?.name || 'Pet'}`}
              </h2>
              <p className="type-body-small text-on-surface-variant mt-0.5">
                Dog grooming rates depend on weight: Small (&lt;10 kg), Medium (10–25 kg), Large (&gt;25 kg).
              </p>
            </div>
            <button
              type="button"
              onClick={closeForm}
              className="type-label-medium px-3.5 py-2 rounded-full bg-background border border-outline-variant text-on-surface-variant hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xl bg-error-container border border-outline-variant p-3.5 text-xs font-semibold text-on-error-container"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleSavePet} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="pet-name" className="type-label-medium font-bold text-on-surface block">
                  Pet Name *
                </label>
                <input
                  id="pet-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={50}
                  required
                  placeholder="e.g. Simba"
                  className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="pet-species" className="type-label-medium font-bold text-on-surface block">
                  Species *
                </label>
                <select
                  id="pet-species"
                  value={species}
                  disabled={formMode === 'edit' && Boolean(editingPet?.hasBookings)}
                  onChange={(e) => setSpecies(e.target.value as 'DOG' | 'CAT')}
                  className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <option value="DOG">Dog</option>
                  <option value="CAT">Cat</option>
                </select>
                {formMode === 'edit' && editingPet?.hasBookings && (
                  <p className="text-[11px] text-on-surface-variant">
                    Species cannot be changed because this pet already has bookings.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="pet-breed" className="type-label-medium font-bold text-on-surface block">
                  Breed (optional)
                </label>
                <input
                  id="pet-breed"
                  type="text"
                  value={breed}
                  onChange={(e) => setBreed(e.target.value)}
                  maxLength={50}
                  placeholder="e.g. Golden Retriever"
                  className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="pet-weight" className="type-label-medium font-bold text-on-surface block">
                  Weight in kg (optional{species === 'DOG' ? ', required for dog grooming' : ''})
                </label>
                <input
                  id="pet-weight"
                  type="number"
                  step="0.1"
                  min={MIN_PET_WEIGHT_KG}
                  max={MAX_PET_WEIGHT_KG}
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                  placeholder="e.g. 18.5"
                  className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
                />
                <p className="text-[11px] text-on-surface-variant">
                  {species === 'DOG' && previewDogTier
                    ? `Computed dog grooming size tier: ${previewDogTier}`
                    : `Accepted range: ${MIN_PET_WEIGHT_KG} to ${MAX_PET_WEIGHT_KG} kg (up to 1 decimal place).`}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="pet-notes" className="type-label-medium font-bold text-on-surface block">
                Care Notes (optional)
              </label>
              <textarea
                id="pet-notes"
                rows={3}
                value={careNotes}
                onChange={(e) => setCareNotes(e.target.value)}
                maxLength={500}
                placeholder="e.g. Sensitive skin, prefers gentle brushing"
                className="w-full px-4 py-3 rounded-xl bg-surface-container-lowest border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="type-label-large inline-flex items-center justify-center px-6 py-3 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                {saving
                  ? 'Saving Pet...'
                  : formMode === 'add'
                  ? 'Save Pet'
                  : 'Save Changes'}
              </button>
              <button
                type="button"
                onClick={closeForm}
                className="type-label-large inline-flex items-center justify-center px-5 py-3 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {loading ? (
        <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-6 shadow-soft space-y-3">
          <div className="h-5 w-36 rounded-lg bg-surface-container animate-pulse" />
          <div className="h-20 w-full rounded-xl bg-background animate-pulse" />
          <div className="h-20 w-full rounded-xl bg-background animate-pulse" />
        </div>
      ) : loadError ? (
        <div className="bg-error-container border border-outline-variant rounded-2xl p-5 shadow-soft flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs font-semibold text-on-error-container">{loadError}</p>
          <button
            type="button"
            onClick={() => void fetchPets()}
            className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:bg-background shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Active Pets Section */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-outline-variant">
              <div>
                <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                  Active Pets ({activePets.length})
                </h2>
                <p className="type-body-small text-on-surface-variant">
                  These pets are available when making new grooming, daycare, or boarding bookings.
                </p>
              </div>
              {formMode === 'closed' && (
                <button
                  type="button"
                  onClick={openAddForm}
                  className="type-label-medium text-primary hover:underline px-3 py-1.5 rounded-full transition-colors cursor-pointer"
                >
                  + Add Pet
                </button>
              )}
            </div>

            {activePets.length === 0 ? (
              <div className="bg-background border border-outline-variant rounded-xl p-7 text-center space-y-3">
                <p className="type-title-medium font-bold text-on-surface">No active pets yet</p>
                <p className="type-body-small text-on-surface-variant max-w-md mx-auto">
                  Add your dog or cat profile to speed up booking and calculate grooming size tiers automatically.
                </p>
                <div>
                  <button
                    type="button"
                    onClick={openAddForm}
                    className="type-label-large inline-flex items-center justify-center px-5 py-2.5 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 cursor-pointer"
                  >
                    + Add Your First Pet
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {activePets.map((pet) => {
                  const computedTier =
                    pet.species === 'DOG' ? calculateDogSizeTier(pet.weightKg) : null;
                  const missingDogWeight = pet.species === 'DOG' && computedTier === null;

                  return (
                    <div
                      key={pet.id}
                      className="bg-background border border-outline-variant rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        <span
                          className="w-11 h-11 rounded-xl bg-surface-container-lowest border border-outline-variant flex items-center justify-center text-xl shrink-0"
                          aria-hidden="true"
                        >
                          {pet.species === 'CAT' ? '🐱' : '🐕'}
                        </span>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-on-surface">{pet.name}</h3>
                            {computedTier && (
                              <span className="px-2.5 py-0.5 rounded-full bg-surface-container text-primary border border-outline-variant text-[11px] font-bold">
                                {computedTier}
                              </span>
                            )}
                            {missingDogWeight && (
                              <span className="px-2.5 py-0.5 rounded-full bg-warning-container text-on-warning-container text-[11px] font-bold">
                                Weight needed for grooming
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-on-surface-variant">
                            {pet.species === 'CAT' ? 'Cat' : 'Dog'}
                            {pet.breed ? ` · ${pet.breed}` : ''}
                            {pet.weightKg !== null ? ` · ${pet.weightKg} kg` : ' · Weight not set'}
                          </p>
                          {pet.careNotes && (
                            <p className="text-xs text-on-surface-variant break-words">
                              Care notes: {pet.careNotes}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditForm(pet)}
                          className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface hover:border-primary hover:text-primary transition-colors cursor-pointer"
                        >
                          {missingDogWeight ? 'Add Weight / Edit' : 'Edit'}
                        </button>

                        {confirmArchiveId === pet.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={archivingId === pet.id}
                              onClick={() => void handleArchiveToggle(pet, 'archive')}
                              className="type-label-medium px-3.5 py-2 rounded-full bg-error-container text-on-error-container font-bold cursor-pointer disabled:opacity-50"
                            >
                              {archivingId === pet.id ? 'Archiving...' : 'Confirm Archive'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmArchiveId(null)}
                              className="type-label-medium px-3 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface-variant cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmArchiveId(pet.id)}
                            className="type-label-medium px-4 py-2 rounded-full bg-surface-container border border-outline-variant text-on-surface-variant hover:bg-error-container hover:text-on-error-container transition-colors cursor-pointer"
                          >
                            Archive
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Archived Pets Section */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 sm:p-6 shadow-soft space-y-4">
            <div className="space-y-1 pb-3 border-b border-outline-variant">
              <h2 className="type-title-medium sm:type-title-large font-bold text-on-surface">
                Archived Pets ({archivedPets.length})
              </h2>
              <p className="type-body-small text-on-surface-variant">
                Archived pets cannot be selected for new bookings, while past booking history and pet snapshots remain intact. You can unarchive a pet at any time.
              </p>
            </div>

            {archivedPets.length === 0 ? (
              <div className="bg-background border border-outline-variant rounded-xl p-5 text-xs text-on-surface-variant">
                No archived pets.
              </div>
            ) : (
              <div className="space-y-3">
                {archivedPets.map((pet) => (
                  <div
                    key={pet.id}
                    className="bg-background border border-outline-variant rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        className="w-10 h-10 rounded-xl bg-surface-container-lowest border border-outline-variant flex items-center justify-center text-lg shrink-0"
                        aria-hidden="true"
                      >
                        {pet.species === 'CAT' ? '🐱' : '🐕'}
                      </span>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-bold text-on-surface">{pet.name}</h3>
                          <span className="px-2.5 py-0.5 rounded-full bg-surface-container text-on-surface-variant text-[11px] font-semibold">
                            Archived
                          </span>
                        </div>
                        <p className="text-xs text-on-surface-variant">
                          {pet.species === 'CAT' ? 'Cat' : 'Dog'}
                          {pet.breed ? ` · ${pet.breed}` : ''}
                          {pet.weightKg !== null ? ` · ${pet.weightKg} kg` : ''}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={archivingId === pet.id}
                      onClick={() => void handleArchiveToggle(pet, 'unarchive')}
                      className="type-label-medium px-4 py-2 rounded-full bg-surface-container-lowest border border-outline-variant text-primary hover:border-primary transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {archivingId === pet.id ? 'Restoring...' : 'Unarchive'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* Compact Vaccination Reminders (Moved below main pet content; informational only per BR-007) */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 sm:p-5 shadow-soft space-y-3">
        <div className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
          Vaccination Notes (No Document Upload Needed)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="bg-background border border-outline-variant rounded-xl p-3.5 space-y-1">
            <p className="text-xs font-bold text-on-surface">🐕 Dog Vaccination Reminder (DHPP)</p>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {DOG_VACCINATION_REMINDER}
            </p>
          </div>
          <div className="bg-background border border-outline-variant rounded-xl p-3.5 space-y-1">
            <p className="text-xs font-bold text-on-surface">🐱 Cat Vaccination Reminder (FVRCP)</p>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {CAT_VACCINATION_REMINDER}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
