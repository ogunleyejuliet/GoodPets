const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets Task 5 Evidence 10: Logout Network-Failure & Retry Test Suite ===\n');

process.env.AUTH_SECRET = 'super-secret-test-auth-encryption-key-32chars!';
process.env.NODE_ENV = 'test';

const ROOT = path.resolve(__dirname, '..');

function loadTsModule(relPath, customMocks = {}) {
  const fullPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      resolveJsonModule: true,
    },
  });

  const mod = new Module(fullPath);
  mod.filename = fullPath;
  mod.paths = Module._nodeModulePaths(path.dirname(fullPath));

  const originalRequire = mod.require.bind(mod);
  mod.require = (request) => {
    if (Object.prototype.hasOwnProperty.call(customMocks, request)) {
      return customMocks[request];
    }
    if (request.startsWith('@/')) {
      const mappedRel = path.join('src', request.slice(2));
      for (const ext of ['.ts', '.tsx']) {
        const candidate = path.resolve(ROOT, mappedRel + ext);
        if (fs.existsSync(candidate)) {
          return loadTsModule(path.relative(ROOT, candidate), customMocks);
        }
      }
    }
    return originalRequire(request);
  };

  mod._compile(transpiled.outputText, fullPath);
  return mod.exports;
}

function createNextServerStub() {
  class MockNextResponse {
    constructor(body, init = {}) {
      this._body = body;
      this.status = init.status || 200;
      this.cookies = {
        _cookies: new Map(),
        set: (name, val, opts) => {
          this.cookies._cookies.set(name, { val, opts });
        },
      };
    }
    static json(data, init = {}) {
      return new MockNextResponse(data, init);
    }
    async json() {
      return this._body;
    }
  }
  return { NextResponse: MockNextResponse };
}

function depsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function findElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children !== undefined) {
    findElements(node.props.children, predicate, out);
  }
  return out;
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join(' ');
  if (typeof node === 'object' && node.props) return extractText(node.props.children);
  return '';
}

function createBookPageHarness(fetchImpl, initialSessionStorage = {}) {
  const storageMap = new Map(Object.entries(initialSessionStorage));

  global.window = {
    location: { search: '', origin: 'http://localhost:3000', href: 'http://localhost:3000/book' },
    scrollTo: () => {},
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  global.document = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  global.sessionStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };
  global.fetch = fetchImpl;

  const hooks = [];
  const pendingEffects = [];
  let hookCursor = 0;
  let currentTree = null;
  let renderScheduled = false;

  const reactRuntime = {
    useState: (initial) => {
      const idx = hookCursor++;
      if (!(idx in hooks)) {
        hooks[idx] = {
          kind: 'state',
          value: typeof initial === 'function' ? initial() : initial,
        };
      }
      const setState = (updater) => {
        const nextVal =
          typeof updater === 'function' ? updater(hooks[idx].value) : updater;
        if (!Object.is(hooks[idx].value, nextVal)) {
          hooks[idx].value = nextVal;
          scheduleRender();
        }
      };
      return [hooks[idx].value, setState];
    },
    useRef: (initial) => {
      const idx = hookCursor++;
      if (!(idx in hooks)) {
        hooks[idx] = { kind: 'ref', value: { current: initial } };
      }
      return hooks[idx].value;
    },
    useCallback: (fn, deps) => {
      const idx = hookCursor++;
      if (!(idx in hooks) || !depsEqual(hooks[idx].deps, deps)) {
        hooks[idx] = { kind: 'callback', value: fn, deps };
      }
      return hooks[idx].value;
    },
    useEffect: (effect, deps) => {
      const idx = hookCursor++;
      const prev = hooks[idx];
      if (!prev || !deps || !depsEqual(prev.deps, deps)) {
        hooks[idx] = { kind: 'effect', deps, cleanup: prev?.cleanup };
        pendingEffects.push({ idx, effect });
      }
    },
  };

  const jsxFactory = (type, props, key) => ({ type, props: props || {}, key });
  const createZustandMock = () => ({
    create: (initializer) => {
      let state;
      const listeners = new Set();
      const setState = (partial, replace) => {
        const next = typeof partial === 'function' ? partial(state) : partial;
        const merged = replace ? next : Object.assign({}, state, next);
        if (!Object.is(merged, state)) {
          state = merged;
          listeners.forEach((listener) => listener());
        }
      };
      const getState = () => state;
      const subscribe = (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      };
      const api = { setState, getState, subscribe };
      state = initializer(setState, getState, api);
      const useStore = (selector = (value) => value) => {
        const [, forceRender] = reactRuntime.useState(0);
        reactRuntime.useEffect(
          () => subscribe(() => forceRender((value) => value + 1)),
          []
        );
        return selector(getState());
      };
      Object.assign(useStore, api);
      return useStore;
    },
  });
  const toastApi = { showToast: () => undefined };

  const mocks = {
    react: { ...reactRuntime, default: reactRuntime },
    'react/jsx-runtime': {
      Fragment: Symbol('Fragment'),
      jsx: jsxFactory,
      jsxs: jsxFactory,
    },
    zustand: createZustandMock(),
    '@/app/ToastProvider': { useToast: () => toastApi },
    'next/image': { default: (props) => ({ type: 'img', props }) },
    'next/link': { default: (props) => ({ type: 'a', props }) },
  };

  const { default: BookPage } = loadTsModule('src/app/book/page.tsx', mocks);

  function renderOnce() {
    hookCursor = 0;
    pendingEffects.length = 0;
    currentTree = BookPage({});
    const toRun = pendingEffects.splice(0, pendingEffects.length);
    for (const item of toRun) {
      if (typeof hooks[item.idx].cleanup === 'function') hooks[item.idx].cleanup();
      hooks[item.idx].cleanup = item.effect();
    }
  }

  function scheduleRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    queueMicrotask(() => {
      renderScheduled = false;
      renderOnce();
    });
  }

  async function flush(turns = 10) {
    for (let i = 0; i < turns; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  renderOnce();

  return {
    getText: () => extractText(currentTree),
    findButtonsByText: (needle) =>
      findElements(
        currentTree,
        (el) => el.type === 'button' && extractText(el).includes(needle)
      ),
    findAlertBanner: () =>
      findElements(currentTree, (el) => el.props && el.props.role === 'alert')[0] || null,
    flush,
    unmount: () => {
      for (const h of hooks) {
        if (h?.kind === 'effect' && typeof h.cleanup === 'function') h.cleanup();
      }
    },
  };
}

const USER_A = {
  id: 'usr_cust_a',
  customerId: '6068',
  name: 'Test Customer A',
  email: 'test.customer.a@example.com',
  role: 'CUSTOMER',
};

const PET_A = {
  id: 'pet_a',
  ownerId: USER_A.id,
  name: 'Test Pet A',
  species: 'DOG',
  breed: 'Mixed',
  weightKg: 8,
  careNotes: null,
  createdAt: new Date().toISOString(),
};

async function runTests() {
  // Set up real auth module + signout route against an in-memory Session store
  const sessions = new Map();
  let dbDown = false;
  let currentCookieToken = null;

  const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

  const rawToken1 = crypto.randomBytes(32).toString('base64url');
  sessions.set('sess_1', {
    id: 'sess_1',
    userId: USER_A.id,
    tokenHash: hashToken(rawToken1),
  });
  currentCookieToken = rawToken1;

  const mockPrisma = {
    session: {
      deleteMany: async ({ where }) => {
        if (dbDown) {
          throw new Error('P1001: Can not reach database server');
        }
        let count = 0;
        for (const [id, row] of sessions.entries()) {
          if (row.tokenHash === where.tokenHash) {
            sessions.delete(id);
            count++;
          }
        }
        return { count };
      },
    },
  };

  const nextHeadersMock = {
    cookies: () => ({
      get: (name) =>
        name === 'goodpets_session' && currentCookieToken
          ? { value: currentCookieToken }
          : undefined,
    }),
  };

  const routeMocks = {
    'next/server': createNextServerStub(),
    'next/headers': nextHeadersMock,
    '@/lib/prisma': { __esModule: true, default: mockPrisma, prisma: mockPrisma },
    '@prisma/client': { Prisma: {} },
  };

  const signoutRoute = loadTsModule('src/app/api/auth/signout/route.ts', routeMocks);

  // -------------------------------------------------------------------------
  // 1. Server route: DB error during sign-out returns HTTP 500 & keeps cookie + Session
  // -------------------------------------------------------------------------
  dbDown = true;
  const errRes = await signoutRoute.POST();
  const errBody = await errRes.json();
  assert.strictEqual(errRes.status, 500, 'Signout DB error must return HTTP 500');
  assert.strictEqual(errBody.success, false, 'Signout DB error must not report success: true');
  assert.ok(
    errBody.error && errBody.error.toLowerCase().includes('could not confirm sign-out'),
    'Signout DB error must explain server could not confirm sign-out'
  );
  assert.strictEqual(
    errRes.cookies._cookies.has('goodpets_session'),
    false,
    'Signout DB error must NOT clear cookie so retry can revoke the Session row'
  );
  assert.strictEqual(sessions.size, 1, 'Session row remains in DB until server succeeds');
  console.log('✓ Test 1 passed: POST /api/auth/signout returns 500 and preserves cookie when DB fails');

  // Recover DB -> retry deletes Session row and clears cookie
  dbDown = false;
  const okRes = await signoutRoute.POST();
  const okBody = await okRes.json();
  assert.strictEqual(okRes.status, 200);
  assert.strictEqual(okBody.success, true);
  assert.strictEqual(okRes.cookies._cookies.get('goodpets_session').opts.maxAge, 0);
  assert.strictEqual(sessions.size, 0, 'Retry deletes DB Session row');
  console.log('✓ Test 2 passed: Retrying POST /api/auth/signout deletes Session row and clears cookie');

  // Re-seed fresh session for UI tests
  const rawToken2 = crypto.randomBytes(32).toString('base64url');
  sessions.set('sess_2', {
    id: 'sess_2',
    userId: USER_A.id,
    tokenHash: hashToken(rawToken2),
  });
  currentCookieToken = rawToken2;

  const initialStorage = {
    goodpets_customer_session: JSON.stringify(USER_A),
    goodpets_booking_context: JSON.stringify({
      service: 'grooming',
      species: 'dog',
      dogSize: 'small',
      groomingPackage: 'basic',
      step: 4,
    }),
  };

  // -------------------------------------------------------------------------
  // 2. Client UI: Network failure (TypeError) keeps signed-in state & enables retry
  // -------------------------------------------------------------------------
  let networkOffline = true;
  let pendingDeferred = null;
  let signoutCalls = 0;

  const harness = createBookPageHarness(async (url, opts) => {
    if (url === '/api/auth/me') {
      const active =
        currentCookieToken &&
        [...sessions.values()].some((s) => s.tokenHash === hashToken(currentCookieToken));
      return {
        ok: active,
        status: active ? 200 : 401,
        json: async () =>
          active ? { authenticated: true, user: USER_A } : { authenticated: false, user: null },
      };
    }
    if (url === '/api/pets') {
      return { ok: true, status: 200, json: async () => ({ success: true, pets: [PET_A] }) };
    }
    if (url.startsWith('/api/availability')) {
      return { ok: true, status: 200, json: async () => ({ success: true, slots: [] }) };
    }
    if (url === '/api/auth/signout') {
      assert.strictEqual(opts?.method, 'POST');
      signoutCalls += 1;
      if (pendingDeferred) {
        return pendingDeferred.promise;
      }
      if (networkOffline) {
        throw new TypeError('Failed to fetch');
      }
      const res = await signoutRoute.POST();
      if (res.cookies._cookies.get('goodpets_session')?.opts?.maxAge === 0) {
        currentCookieToken = null;
      }
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => res.json(),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }, initialStorage);

  await harness.flush();
  assert(harness.getText().includes('Test Customer A'));
  assert(harness.getText().includes('Test Pet A'));
  assert.strictEqual(sessions.size, 1);

  // Trigger Sign out while network is offline
  const signOutBtn = harness.findButtonsByText('Sign out')[0];
  assert(signOutBtn, 'Sign out button rendered in header');
  await signOutBtn.props.onClick();
  await harness.flush();

  // Verify NO misleading partially logged-out state
  assert.notStrictEqual(
    global.sessionStorage.getItem('goodpets_customer_session'),
    null,
    'sessionStorage auth must remain intact when logout fails'
  );
  assert(harness.findButtonsByText('Sign out').length > 0, 'Sign out button stays visible for retry');
  assert(harness.getText().includes('Test Customer A'), 'Header still displays signed-in user');
  assert(harness.getText().includes('Test Pet A'), 'User booking/pet state must NOT be wiped on failed logout');
  assert(!harness.getText().includes('Sign in to continue'), 'Must NOT redirect to Step 3 Sign-In on failed logout');
  assert.strictEqual(sessions.size, 1, 'Server Session row still exists');

  // Verify clear, accurate alert with Retry button
  const alert = harness.findAlertBanner();
  assert(alert, 'Error alert banner displayed on failed logout');
  const alertText = extractText(alert);
  assert(
    alertText.includes('Could not confirm sign-out with the server'),
    'Alert clearly states server could not confirm sign-out'
  );
  const retryBtn = harness.findButtonsByText('Retry Sign out')[0];
  assert(retryBtn, 'Retry Sign out button offered inside alert');
  console.log('✓ Test 3 passed: Network failure keeps signed-in state, avoids partial logout, and displays accurate error + Retry button');

  // Restore connectivity and retry via "Retry Sign out" button
  networkOffline = false;
  await retryBtn.props.onClick();
  await harness.flush();

  assert.strictEqual(sessions.size, 0, 'Retry deleted server-side Session row');
  assert.strictEqual(currentCookieToken, null, 'Browser cookie cleared on confirmed logout');
  assert.strictEqual(
    global.sessionStorage.getItem('goodpets_customer_session'),
    null,
    'sessionStorage auth cleared after confirmed logout'
  );
  assert.strictEqual(harness.findAlertBanner(), null, 'Error banner cleared after confirmed logout');
  assert(!harness.getText().includes('Test Pet A'), 'User-scoped pet data cleared after confirmed logout');
  assert(harness.getText().includes('Sign in to continue'), 'Wizard returned to Step 3 after confirmed logout');
  console.log('✓ Test 4 passed: Retrying after connectivity returns deletes DB Session row and completes sign-out cleanly');
  harness.unmount();

  // -------------------------------------------------------------------------
  // 3. Client UI + Real Route HTTP 500 -> Retry on recovery + In-flight dedupe
  // -------------------------------------------------------------------------
  const rawToken3 = crypto.randomBytes(32).toString('base64url');
  sessions.set('sess_3', {
    id: 'sess_3',
    userId: USER_A.id,
    tokenHash: hashToken(rawToken3),
  });
  currentCookieToken = rawToken3;
  signoutCalls = 0;

  const harness2 = createBookPageHarness(async (url) => {
    if (url === '/api/auth/me') {
      const active =
        currentCookieToken &&
        [...sessions.values()].some((s) => s.tokenHash === hashToken(currentCookieToken));
      return {
        ok: active,
        status: active ? 200 : 401,
        json: async () =>
          active ? { authenticated: true, user: USER_A } : { authenticated: false, user: null },
      };
    }
    if (url === '/api/pets') {
      return { ok: true, status: 200, json: async () => ({ success: true, pets: [PET_A] }) };
    }
    if (url.startsWith('/api/availability')) {
      return { ok: true, status: 200, json: async () => ({ success: true, slots: [] }) };
    }
    if (url === '/api/auth/signout') {
      signoutCalls += 1;
      if (pendingDeferred) return pendingDeferred.promise;
      const res = await signoutRoute.POST();
      if (res.cookies._cookies.get('goodpets_session')?.opts?.maxAge === 0) {
        currentCookieToken = null;
      }
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => res.json(),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }, initialStorage);

  await harness2.flush();

  // Server returns 500 when DB is down
  dbDown = true;
  await harness2.findButtonsByText('Sign out')[0].props.onClick();
  await harness2.flush();

  assert.strictEqual(sessions.size, 1, 'Session still active after HTTP 500');
  assert(harness2.findAlertBanner(), 'Alert displayed on HTTP 500 response');
  assert(harness2.findButtonsByText('Sign out').length > 0, 'Header Sign out stays available');

  // Recover DB and verify double-click deduplication during in-flight retry
  dbDown = false;
  pendingDeferred = { promise: null, resolve: null };
  pendingDeferred.promise = new Promise((r) => {
    pendingDeferred.resolve = r;
  });

  const retryFromHeader = harness2.findButtonsByText('Sign out')[0];
  const p1 = retryFromHeader.props.onClick();
  await harness2.flush(1);
  // While first request is in-flight, clicking again should not fire a second POST
  await harness2.findButtonsByText('Signing out...')[0].props.onClick();
  assert.strictEqual(signoutCalls, 2, 'Duplicate click ignored while logout request is in flight');

  const finalRouteRes = await signoutRoute.POST();
  if (finalRouteRes.cookies._cookies.get('goodpets_session')?.opts?.maxAge === 0) {
    currentCookieToken = null;
  }
  pendingDeferred.resolve({
    ok: true,
    status: 200,
    json: async () => finalRouteRes.json(),
  });
  await p1;
  await harness2.flush();

  assert.strictEqual(sessions.size, 0, 'DB Session row deleted on header retry');
  assert.strictEqual(currentCookieToken, null, 'Cookie cleared on header retry');
  assert.strictEqual(global.sessionStorage.getItem('goodpets_customer_session'), null);
  assert(harness2.getText().includes('Sign in to continue'));
  console.log('✓ Test 5 passed: HTTP 500 error preserves session, deduplicates in-flight retry, and succeeds on recovery');
  harness2.unmount();

  console.log('\nALL 5 LOGOUT NETWORK-FAILURE & RETRY TESTS PASSED.');
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
