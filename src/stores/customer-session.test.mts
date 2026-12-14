import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

function createMemoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.has(key) ? values.get(key)! : null;
    },
    key(index: number) {
      return Array.from(values.keys())[index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  } as Storage;
}

const storage = createMemoryStorage();

Object.defineProperty(globalThis, 'window', {
  value: { sessionStorage: storage },
  configurable: true,
});

const {
  CUSTOMER_BOOKING_DRAFT_STORAGE_KEY,
  CUSTOMER_SESSION_STORAGE_KEY,
  useCustomerSession,
} = await import('./customer-session.ts');

const userA = {
  id: 'user-a',
  customerId: '1001',
  name: 'Ada A',
  email: 'ada@example.com',
  phone: '+2348011111111',
  role: 'CUSTOMER',
};

const userB = {
  id: 'user-b',
  customerId: '1002',
  name: 'Bola B',
  email: 'bola@example.com',
  phone: '+2348022222222',
  role: 'CUSTOMER',
};

let fetchHandler: ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | null = null;
let fetchCalls = 0;

globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  fetchCalls += 1;
  if (!fetchHandler) throw new Error('Unexpected fetch call');
  return fetchHandler(input, init);
}) as typeof fetch;

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetStore() {
  storage.clear();
  fetchHandler = null;
  fetchCalls = 0;
  useCustomerSession.setState({
    status: 'idle',
    user: null,
    lastValidatedAt: null,
    hydrated: false,
  });
}

beforeEach(resetStore);

after(() => {
  delete (globalThis as { window?: unknown }).window;
});

test('hydrate treats stored identity as unverified and strips sensitive fields', () => {
  storage.setItem(
    CUSTOMER_SESSION_STORAGE_KEY,
    JSON.stringify({
      ...userA,
      phone: undefined,
      password: 'never-store-this',
      sessionToken: 'never-store-this-either',
    })
  );

  useCustomerSession.getState().hydrateFromStorage();

  const state = useCustomerSession.getState();
  assert.equal(state.status, 'unverified');
  assert.deepEqual(state.user, { ...userA, phone: null });
  assert.equal(state.lastValidatedAt, null);

  const persisted = JSON.parse(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY)!);
  assert.equal(persisted.password, undefined);
  assert.equal(persisted.sessionToken, undefined);
  assert.deepEqual(Object.keys(persisted).sort(), [
    'customerId',
    'email',
    'id',
    'name',
    'phone',
    'role',
  ]);
});

test('hydrate without stored identity becomes anonymous', () => {
  useCustomerSession.getState().hydrateFromStorage();

  const state = useCustomerSession.getState();
  assert.equal(state.status, 'anonymous');
  assert.equal(state.user, null);
  assert.equal(state.hydrated, true);
});

test('setAuthenticated stores only the safe projection and normalizes fallbacks', () => {
  useCustomerSession.getState().setAuthenticated({
    id: 'user-a',
    email: 'ada@example.com',
    name: null,
    role: null,
  });

  const state = useCustomerSession.getState();
  assert.equal(state.status, 'authenticated');
  assert.equal(state.user?.name, 'ada');
  assert.equal(state.user?.role, 'CUSTOMER');
  assert.ok((state.lastValidatedAt ?? 0) > 0);

  const persisted = JSON.parse(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY)!);
  assert.deepEqual(Object.keys(persisted).sort(), [
    'customerId',
    'email',
    'id',
    'name',
    'phone',
    'role',
  ]);
});

test('updateProfile updates the shared projection and persisted session', () => {
  useCustomerSession.getState().setAuthenticated(userA);
  useCustomerSession.getState().updateProfile({
    name: 'Ada Updated',
    phone: '+2348099999999',
  });

  assert.equal(useCustomerSession.getState().user?.name, 'Ada Updated');
  assert.equal(useCustomerSession.getState().user?.phone, '+2348099999999');

  const persisted = JSON.parse(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY)!);
  assert.equal(persisted.name, 'Ada Updated');
  assert.equal(persisted.phone, '+2348099999999');
});

test('updating the same account preserves the booking draft', () => {
  useCustomerSession.getState().setAuthenticated(userA);
  storage.setItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY, '{"service":"grooming"}');

  useCustomerSession.getState().setAuthenticated(userA);

  assert.equal(storage.getItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY), '{"service":"grooming"}');
});

test('switching accounts clears the previous booking draft', () => {
  useCustomerSession.getState().setAuthenticated(userA);
  storage.setItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY, '{"service":"grooming"}');

  useCustomerSession.getState().setAuthenticated(userB);

  assert.equal(useCustomerSession.getState().user?.id, 'user-b');
  assert.equal(storage.getItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY), null);
});

test('clearSession removes identity and booking draft', () => {
  useCustomerSession.getState().setAuthenticated(userA);
  storage.setItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY, '{"service":"boarding"}');

  useCustomerSession.getState().clearSession();

  const state = useCustomerSession.getState();
  assert.equal(state.status, 'anonymous');
  assert.equal(state.user, null);
  assert.equal(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY), null);
  assert.equal(storage.getItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY), null);
});

test('successful revalidation confirms the server identity', async () => {
  fetchHandler = async () => jsonResponse({ authenticated: true, user: userA });

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.user?.id, 'user-a');
  assert.equal(result.accountChanged, false);
  assert.equal(result.networkError, false);
  assert.equal(useCustomerSession.getState().status, 'authenticated');
  assert.ok((useCustomerSession.getState().lastValidatedAt ?? 0) > 0);
});

test('revalidation detects account changes and clears the old draft', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  storage.setItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY, '{"service":"grooming"}');
  fetchHandler = async () => jsonResponse({ authenticated: true, user: userB });

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.accountChanged, true);
  assert.equal(result.user?.id, 'user-b');
  assert.equal(useCustomerSession.getState().user?.id, 'user-b');
  assert.equal(storage.getItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY), null);
});

test('a 401 confirms session loss and clears local state', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  storage.setItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY, '{"service":"grooming"}');
  fetchHandler = async () => jsonResponse({ authenticated: false }, 401);

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.sessionLost, true);
  assert.equal(result.confirmedInvalid, true);
  assert.equal(useCustomerSession.getState().user, null);
  assert.equal(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY), null);
  assert.equal(storage.getItem(CUSTOMER_BOOKING_DRAFT_STORAGE_KEY), null);
});

test('an authenticated false payload clears local state', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  fetchHandler = async () => jsonResponse({ authenticated: false });

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.sessionLost, true);
  assert.equal(result.confirmedInvalid, true);
  assert.equal(useCustomerSession.getState().user, null);
});

test('network failures do not clear the current projection', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  fetchHandler = async () => {
    throw new Error('offline');
  };

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.networkError, true);
  assert.equal(useCustomerSession.getState().user?.id, 'user-a');
  assert.notEqual(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY), null);
});

test('server errors do not clear the current projection', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  fetchHandler = async () => jsonResponse({ error: 'unavailable' }, 500);

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.networkError, true);
  assert.equal(useCustomerSession.getState().user?.id, 'user-a');
});

test('malformed success payloads do not clear the current projection', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  fetchHandler = async () => jsonResponse({ unexpected: true });

  const result = await useCustomerSession.getState().revalidate();

  assert.equal(result.networkError, true);
  assert.equal(useCustomerSession.getState().user?.id, 'user-a');
});

test('delayed older responses cannot overwrite a newer identity', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  const first = deferred<Response>();
  const second = deferred<Response>();
  let call = 0;
  fetchHandler = async () => {
    call += 1;
    return call === 1 ? first.promise : second.promise;
  };

  const firstResultPromise = useCustomerSession.getState().revalidate();
  const secondResultPromise = useCustomerSession.getState().revalidate();

  second.resolve(jsonResponse({ authenticated: true, user: userB }));
  const secondResult = await secondResultPromise;
  assert.equal(secondResult.user?.id, 'user-b');

  first.resolve(jsonResponse({ authenticated: true, user: { ...userA, id: 'user-c' } }));
  const firstResult = await firstResultPromise;

  assert.equal(firstResult.stale, true);
  assert.equal(firstResult.user, null);
  assert.equal(useCustomerSession.getState().user?.id, 'user-b');
});

test('a delayed 401 cannot clear a newer valid identity', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  const first = deferred<Response>();
  const second = deferred<Response>();
  let call = 0;
  fetchHandler = async () => {
    call += 1;
    return call === 1 ? first.promise : second.promise;
  };

  const firstResultPromise = useCustomerSession.getState().revalidate();
  const secondResultPromise = useCustomerSession.getState().revalidate();

  second.resolve(jsonResponse({ authenticated: true, user: userB }));
  await secondResultPromise;

  first.resolve(jsonResponse({ authenticated: false }, 401));
  const firstResult = await firstResultPromise;

  assert.equal(firstResult.stale, true);
  assert.equal(useCustomerSession.getState().user?.id, 'user-b');
  assert.notEqual(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY), null);
});

test('signing in invalidates an older in-flight revalidation', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  const pending = deferred<Response>();
  fetchHandler = async () => pending.promise;

  const revalidation = useCustomerSession.getState().revalidate();
  useCustomerSession.getState().setAuthenticated(userB);

  pending.resolve(jsonResponse({ authenticated: false }, 401));
  const result = await revalidation;

  assert.equal(result.stale, true);
  assert.equal(useCustomerSession.getState().user?.id, 'user-b');
});

test('clearing the session invalidates an older in-flight revalidation', async () => {
  useCustomerSession.getState().setAuthenticated(userA);
  const pending = deferred<Response>();
  fetchHandler = async () => pending.promise;

  const revalidation = useCustomerSession.getState().revalidate();
  useCustomerSession.getState().clearSession();

  pending.resolve(jsonResponse({ authenticated: true, user: userA }));
  const result = await revalidation;

  assert.equal(result.stale, true);
  assert.equal(useCustomerSession.getState().user, null);
  assert.equal(storage.getItem(CUSTOMER_SESSION_STORAGE_KEY), null);
});
