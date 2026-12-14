import { create } from 'zustand';

export const CUSTOMER_SESSION_STORAGE_KEY = 'goodpets_customer_session';
export const CUSTOMER_BOOKING_DRAFT_STORAGE_KEY = 'goodpets_booking_context';

export type CustomerSessionStatus = 'idle' | 'unverified' | 'authenticated' | 'anonymous';

export interface CustomerSessionUser {
  id: string;
  customerId: string | null;
  name: string;
  email: string;
  phone: string | null;
  role: string;
}

export interface CustomerSessionUserInput {
  id: string;
  customerId?: string | null;
  name?: string | null;
  email: string;
  phone?: string | null;
  role?: string | null;
}

export interface CustomerSessionRevalidation {
  user: CustomerSessionUser | null;
  accountChanged: boolean;
  sessionLost: boolean;
  confirmedInvalid: boolean;
  networkError: boolean;
  stale: boolean;
}

interface CustomerSessionState {
  status: CustomerSessionStatus;
  user: CustomerSessionUser | null;
  lastValidatedAt: number | null;
  hydrated: boolean;
  hydrateFromStorage: () => void;
  setAuthenticated: (user: CustomerSessionUserInput) => CustomerSessionUser | null;
  updateProfile: (patch: { name?: string | null; phone?: string | null }) => void;
  clearSession: () => void;
  revalidate: () => Promise<CustomerSessionRevalidation>;
}

let revalidationSequence = 0;

function getSessionStorage(): Storage | null {
  if (typeof window !== 'undefined') {
    try {
      if (window.sessionStorage) return window.sessionStorage;
    } catch {}
  }

  try {
    if (typeof globalThis.sessionStorage !== 'undefined') return globalThis.sessionStorage;
  } catch {
    return null;
  }

  return null;
}

function normalizeUser(
  input: CustomerSessionUserInput,
  previous?: CustomerSessionUser | null
): CustomerSessionUser | null {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  if (!id || !email) return null;

  const name =
    typeof input.name === 'string' && input.name.trim()
      ? input.name.trim()
      : previous?.id === id && previous.name
        ? previous.name
        : email.split('@')[0];

  const customerId =
    input.customerId !== undefined
      ? typeof input.customerId === 'string' && input.customerId.trim()
        ? input.customerId.trim()
        : null
      : previous?.id === id
        ? previous.customerId
        : null;

  const phone =
    input.phone !== undefined
      ? typeof input.phone === 'string' && input.phone.trim()
        ? input.phone.trim()
        : null
      : previous?.id === id
        ? previous.phone
        : null;

  const role =
    input.role !== undefined
      ? typeof input.role === 'string' && input.role.trim()
        ? input.role.trim()
        : 'CUSTOMER'
      : previous?.id === id && previous.role
        ? previous.role
        : 'CUSTOMER';

  return { id, customerId, name, email, phone, role };
}

function toSafeStoredUser(user: CustomerSessionUser): CustomerSessionUser {
  return {
    id: user.id,
    customerId: user.customerId,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
  };
}

function readStoredUser(): CustomerSessionUser | null {
  const storage = getSessionStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(CUSTOMER_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      storage.removeItem(CUSTOMER_SESSION_STORAGE_KEY);
      return null;
    }
    const normalized = normalizeUser(parsed as CustomerSessionUserInput);
    if (!normalized) storage.removeItem(CUSTOMER_SESSION_STORAGE_KEY);
    return normalized;
  } catch {
    storage.removeItem(CUSTOMER_SESSION_STORAGE_KEY);
    return null;
  }
}

function writeStoredUser(user: CustomerSessionUser): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(CUSTOMER_SESSION_STORAGE_KEY, JSON.stringify(toSafeStoredUser(user)));
  } catch {}
}

function removeStoredSession(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(CUSTOMER_SESSION_STORAGE_KEY);
  } catch {}
}

function removeBookingDraft(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY);
  } catch {}
}

function networkErrorResult(): CustomerSessionRevalidation {
  return {
    user: null,
    accountChanged: false,
    sessionLost: false,
    confirmedInvalid: false,
    networkError: true,
    stale: false,
  };
}

function staleResult(): CustomerSessionRevalidation {
  return {
    user: null,
    accountChanged: false,
    sessionLost: false,
    confirmedInvalid: false,
    networkError: false,
    stale: true,
  };
}

export const useCustomerSession = create<CustomerSessionState>((set, get) => ({
  status: 'idle',
  user: null,
  lastValidatedAt: null,
  hydrated: false,

  hydrateFromStorage: () => {
    if (get().hydrated) return;

    const stored = readStoredUser();
    if (stored) {
      writeStoredUser(stored);
      set({
        status: 'unverified',
        user: stored,
        lastValidatedAt: null,
        hydrated: true,
      });
      return;
    }

    set({
      status: 'anonymous',
      user: null,
      lastValidatedAt: null,
      hydrated: true,
    });
  },

  setAuthenticated: (input) => {
    const previous = get().user;
    const normalized = normalizeUser(input, previous?.id === input.id ? previous : null);
    if (!normalized) return null;

    if (previous && previous.id !== normalized.id) {
      removeBookingDraft();
    }

    revalidationSequence += 1;
    writeStoredUser(normalized);
    set({
      status: 'authenticated',
      user: normalized,
      lastValidatedAt: Date.now(),
      hydrated: true,
    });
    return normalized;
  },

  updateProfile: (patch) => {
    const current = get().user;
    if (!current) return;

    const updated = normalizeUser(
      {
        ...current,
        name: patch.name !== undefined ? patch.name : current.name,
        phone: patch.phone !== undefined ? patch.phone : current.phone,
      },
      current
    );
    if (!updated) return;

    writeStoredUser(updated);
    set({ user: updated });
  },

  clearSession: () => {
    revalidationSequence += 1;
    removeStoredSession();
    removeBookingDraft();
    set({
      status: 'anonymous',
      user: null,
      lastValidatedAt: null,
      hydrated: true,
    });
  },

  revalidate: async () => {
    const requestSequence = ++revalidationSequence;
    const previousUser = get().user;

    try {
      const response = await fetch('/api/auth/me', { cache: 'no-store' });

      if (requestSequence !== revalidationSequence) return staleResult();

      if (response.status === 401) {
        const sessionLost = previousUser !== null || get().user !== null;
        get().clearSession();
        return {
          user: null,
          accountChanged: false,
          sessionLost,
          confirmedInvalid: true,
          networkError: false,
          stale: false,
        };
      }

      if (!response.ok) return networkErrorResult();

      const data: unknown = await response.json().catch(() => null);

      if (requestSequence !== revalidationSequence) return staleResult();

      if (typeof data !== 'object' || data === null) return networkErrorResult();

      const payload = data as {
        authenticated?: unknown;
        user?: unknown;
      };

      if (payload.authenticated === true && payload.user && typeof payload.user === 'object') {
        const currentUser = get().user;
        const candidate = payload.user as CustomerSessionUserInput;
        const normalized = normalizeUser(
          candidate,
          currentUser?.id === candidate.id ? currentUser : null
        );

        if (!normalized) return networkErrorResult();

        const accountChanged = currentUser !== null && currentUser.id !== normalized.id;
        const authenticatedUser = get().setAuthenticated(normalized);
        if (!authenticatedUser) return networkErrorResult();

        return {
          user: authenticatedUser,
          accountChanged,
          sessionLost: false,
          confirmedInvalid: false,
          networkError: false,
          stale: false,
        };
      }

      if (payload.authenticated === false) {
        const sessionLost = previousUser !== null || get().user !== null;
        get().clearSession();
        return {
          user: null,
          accountChanged: false,
          sessionLost,
          confirmedInvalid: true,
          networkError: false,
          stale: false,
        };
      }

      return networkErrorResult();
    } catch {
      if (requestSequence !== revalidationSequence) return staleResult();
      return networkErrorResult();
    }
  },
}));
