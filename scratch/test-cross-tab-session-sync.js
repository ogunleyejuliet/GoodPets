const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets Task 5 Evidence 06 Regression: Cross-Tab Session Sync ===\n');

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

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
  const windowListeners = new Map();
  const documentListeners = new Map();

  global.window = {
    location: { search: '', origin: 'http://localhost:3000', href: 'http://localhost:3000/book' },
    scrollTo: () => {},
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      windowListeners.get(type)?.delete(fn);
    },
  };

  global.document = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      documentListeners.get(type)?.delete(fn);
    },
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
  const jsxRuntime = {
    Fragment: Symbol('Fragment'),
    jsx: jsxFactory,
    jsxs: jsxFactory,
  };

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
  const toastMessages = [];
  const toastApi = {
    showToast: (message) => {
      toastMessages.push(String(message));
    },
  };

  const mocks = {
    react: { ...reactRuntime, default: reactRuntime },
    'react/jsx-runtime': jsxRuntime,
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
      if (typeof hooks[item.idx].cleanup === 'function') {
        hooks[item.idx].cleanup();
      }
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
    getTree: () => currentTree,
    getText: () => extractText(currentTree),
    findButtonsByText: (needle) =>
      findElements(
        currentTree,
        (el) => el.type === 'button' && extractText(el).includes(needle)
      ),
    findStatusBanner: () => {
      const message = toastMessages[toastMessages.length - 1];
      return message
        ? { type: 'div', props: { role: 'status', children: message } }
        : null;
    },
    dispatchWindowEvent: (type) => {
      for (const fn of windowListeners.get(type) || []) fn();
    },
    dispatchVisibilityChange: (state = 'visible') => {
      global.document.visibilityState = state;
      for (const fn of documentListeners.get('visibilitychange') || []) fn();
    },
    flush,
    unmount: () => {
      for (const h of hooks) {
        if (h?.kind === 'effect' && typeof h.cleanup === 'function') h.cleanup();
      }
    },
  };
}

const USER_A = {
  id: 'cmx7me77q0000tpeg6jul3qz6',
  customerId: '6068',
  name: 'Test Customer A',
  email: 'test.customer.a.7e3fb3@example.com',
  role: 'CUSTOMER',
};
const PET_A = {
  id: 'cmx7me78f0003tpegzhzwig7f',
  name: 'Test Pet A',
  species: 'DOG',
  breed: 'Mixed',
  weightKg: 8,
  careNotes: null,
};

const USER_B = {
  id: 'cmx7me78c0001tpeg44lzqc6e',
  customerId: '7004',
  name: 'Test Customer B',
  email: 'test.customer.b.7e3fb3@example.com',
  role: 'CUSTOMER',
};
const PET_B = {
  id: 'cmx7me78v0005tpegock61pix',
  name: 'Test Pet B',
  species: 'DOG',
  breed: 'Mixed',
  weightKg: 10,
  careNotes: null,
};

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

async function runTests() {
  // ------------------------------------------------------------------
  // Test 1: Cross-tab cookie switch detected on tab focus / visibilitychange
  // ------------------------------------------------------------------
  {
    let activeUser = USER_A;
    let activePets = [PET_A];
    const callLog = [];

    const harness = createBookPageHarness(
      async (url, opts) => {
        callLog.push({ url, method: opts?.method || 'GET', body: opts?.body });
        if (url === '/api/auth/me') {
          return activeUser
            ? makeJsonResponse(200, { authenticated: true, user: activeUser })
            : makeJsonResponse(401, { authenticated: false, user: null });
        }
        if (url === '/api/pets') {
          return makeJsonResponse(200, { success: true, pets: activePets });
        }
        if (url === '/api/bookings/review') {
          const parsed = JSON.parse(opts.body);
          return makeJsonResponse(200, {
            success: true,
            review: {
              pet: {
                id: activePets[0].id,
                name: activePets[0].name,
                species: activePets[0].species,
                breed: activePets[0].breed,
                formattedWeight: '8 kg',
                sizeTier: 'Small',
                careNotes: null,
              },
              serviceType: parsed.serviceType,
              schedule: {
                appointmentDate: parsed.groomingDate || '2026-12-05',
                appointmentHours: '9:00 AM - 10:30 AM',
                durationMinutes: 90,
                groomingPackage: 'BASIC',
              },
              pricing: {
                formattedUnitPrice: '₦15,000',
                quantityUnit: 'session',
                quantity: 1,
                formattedSubtotal: '₦15,000',
                totalKobo: 1500000,
                formattedTotal: '₦15,000',
              },
              policies: {
                cancellation: 'Bookings cannot be cancelled.',
                rescheduling: 'Reschedule at least 1 Lagos calendar day before.',
                rescheduleDeadline: '2026-12-04',
                vaccinationNotice: 'Bring valid vaccination records.',
              },
            },
          });
        }
        if (url.startsWith('/api/availability')) {
          return makeJsonResponse(200, { success: true, slots: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
      {
        goodpets_customer_session: JSON.stringify(USER_A),
        goodpets_booking_context: JSON.stringify({
          service: 'grooming',
          species: 'dog',
          dogSize: 'small',
          groomingPackage: 'basic',
          step: 4,
        }),
      }
    );

    await harness.flush();
    assert(harness.getText().includes('Test Customer A'), 'Tab 1 starts as Test Customer A');
    assert(harness.getText().includes('Test Pet A'), 'Tab 1 starts with Test Pet A');

    // Tab 1 advances to Step 5 and populates reviewData (Step 6)
    const continueBtn = harness.findButtonsByText('Proceed to Available Dates')[0];
    assert(continueBtn, 'Step 4 Proceed to Available Dates button exists');
    await continueBtn.props.onClick();
    await harness.flush();

    const reviewBtn = harness.findButtonsByText('Proceed to Booking Review')[0];
    assert(reviewBtn, 'Step 5 Proceed to Booking Review button exists');
    await reviewBtn.props.onClick();
    await harness.flush();
    assert(harness.getText().includes('Appointment & Stay Schedule'), 'Reached Step 6 review');

    // Tab 2 signs in as User B (cookie changes)
    activeUser = USER_B;
    activePets = [PET_B];

    // User switches back to Tab 1 -> focus & visibilitychange fire
    harness.dispatchVisibilityChange('visible');
    harness.dispatchWindowEvent('focus');
    await harness.flush();

    const textAfterFocus = harness.getText();
    assert(textAfterFocus.includes('Test Customer B'), 'Header updated to Test Customer B');
    assert(!textAfterFocus.includes('Test Customer A'), 'Old header Test Customer A cleared');
    assert(textAfterFocus.includes('Test Pet B'), 'Loaded Test Pet B for active account');
    assert(!textAfterFocus.includes('Test Pet A'), 'Old pet Test Pet A cleared');
    assert(!textAfterFocus.includes('Appointment & Stay Schedule'), 'Returned from stale Step 6 review');

    const banner = harness.findStatusBanner();
    assert(banner, 'Session switch banner rendered');
    assert(
      extractText(banner).includes('Active account changed to Test Customer B'),
      'Banner names new account'
    );
    const savedSession = JSON.parse(global.sessionStorage.getItem('goodpets_customer_session'));
    assert.strictEqual(savedSession.id, USER_B.id, 'sessionStorage synced to User B');

    harness.unmount();
    console.log('✓ Test 1 passed: Cross-tab focus revalidates user, resets stale booking/pet state, shows notice, and loads User B pets');
  }

  // ------------------------------------------------------------------
  // Test 2: Step 4 -> Step 5 WITHOUT prior focus event revalidates BEFORE /api/pets
  // ------------------------------------------------------------------
  {
    let activeUser = USER_A;
    let activePets = [PET_A];
    const fetchOrder = [];

    const harness = createBookPageHarness(
      async (url) => {
        fetchOrder.push(`${url}:${activeUser.id}`);
        if (url === '/api/auth/me') {
          return makeJsonResponse(200, { authenticated: true, user: activeUser });
        }
        if (url === '/api/pets') {
          return makeJsonResponse(200, { success: true, pets: activePets });
        }
        if (url.startsWith('/api/availability')) {
          return makeJsonResponse(200, { success: true, slots: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
      {
        goodpets_customer_session: JSON.stringify(USER_A),
        goodpets_booking_context: JSON.stringify({
          service: 'grooming',
          species: 'dog',
          dogSize: 'small',
          groomingPackage: 'basic',
          step: 4,
        }),
      }
    );

    await harness.flush();
    fetchOrder.length = 0;

    // Cookie silently changed to User B without firing focus/visibilitychange
    activeUser = USER_B;
    activePets = [PET_B];

    // User clicks Step 4 -> Step 5 button directly
    const continueBtn = harness.findButtonsByText('Proceed to Available Dates')[0];
    await continueBtn.props.onClick();
    await harness.flush();

    assert.strictEqual(
      fetchOrder[0],
      `/api/auth/me:${USER_B.id}`,
      'Step transition revalidates /api/auth/me BEFORE calling /api/pets'
    );
    const text = harness.getText();
    assert(text.includes('Test Customer B'), 'User updated to Customer B before showing pets');
    assert(text.includes('Test Pet B'), 'Test Pet B loaded under Customer B');
    assert(!text.includes('Test Customer A'), 'Customer A header never shown with Pet B');
    assert(harness.findStatusBanner(), 'Session switch notice displayed on step transition');

    harness.unmount();
    console.log('✓ Test 2 passed: Step 4 -> Step 5 without focus revalidates /api/auth/me before /api/pets and prevents silent pet swap');
  }

  // ------------------------------------------------------------------
  // Test 3: handleProceedToReview aborts POST /api/bookings/review if cookie changed
  // ------------------------------------------------------------------
  {
    let activeUser = USER_A;
    let activePets = [PET_A];
    let reviewPostCount = 0;

    const harness = createBookPageHarness(
      async (url) => {
        if (url === '/api/auth/me') {
          return makeJsonResponse(200, { authenticated: true, user: activeUser });
        }
        if (url === '/api/pets') {
          return makeJsonResponse(200, { success: true, pets: activePets });
        }
        if (url === '/api/bookings/review') {
          reviewPostCount++;
          return makeJsonResponse(200, { success: true });
        }
        if (url.startsWith('/api/availability')) {
          return makeJsonResponse(200, { success: true, slots: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
      {
        goodpets_customer_session: JSON.stringify(USER_A),
        goodpets_booking_context: JSON.stringify({
          service: 'grooming',
          species: 'dog',
          dogSize: 'small',
          groomingPackage: 'basic',
          step: 4,
        }),
      }
    );

    await harness.flush();
    await harness.findButtonsByText('Proceed to Available Dates')[0].props.onClick();
    await harness.flush();

    // Now on Step 5 with Test Pet A selected; Tab 2 silently switches cookie to User B
    activeUser = USER_B;
    activePets = [PET_B];

    const reviewBtn = harness.findButtonsByText('Proceed to Booking Review')[0];
    await reviewBtn.props.onClick();
    await harness.flush();

    assert.strictEqual(
      reviewPostCount,
      0,
      'POST /api/bookings/review must be aborted when /api/auth/me detects account switch'
    );
    assert(harness.getText().includes('Test Customer B'), 'Account updated to Customer B');
    assert(harness.getText().includes('Test Pet B'), 'Pet list refreshed to Test Pet B');
    assert(harness.findStatusBanner(), 'Session updated banner displayed');

    harness.unmount();
    console.log('✓ Test 3 passed: Proceeding to Review aborts booking review POST when session changed behind the scenes');
  }

  // ------------------------------------------------------------------
  // Test 4: Out-of-order response race guard (slow User A vs fast User B)
  // ------------------------------------------------------------------
  {
    let authCallCount = 0;
    const slowAuthADeferred = createDeferred();
    let currentPets = [PET_A];

    const harness = createBookPageHarness(
      async (url) => {
        if (url === '/api/auth/me') {
          authCallCount++;
          if (authCallCount === 1) {
            return makeJsonResponse(200, { authenticated: true, user: USER_A });
          }
          if (authCallCount === 2) {
            // Slow stale focus check from User A
            return slowAuthADeferred.promise;
          }
          return makeJsonResponse(200, { authenticated: true, user: USER_B });
        }
        if (url === '/api/pets') {
          return makeJsonResponse(200, { success: true, pets: currentPets });
        }
        if (url.startsWith('/api/availability')) {
          return makeJsonResponse(200, { success: true, slots: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
      {
        goodpets_customer_session: JSON.stringify(USER_A),
        goodpets_booking_context: JSON.stringify({
          service: 'grooming',
          species: 'dog',
          dogSize: 'small',
          groomingPackage: 'basic',
          step: 4,
        }),
      }
    );

    await harness.flush();
    assert(harness.getText().includes('Test Customer A'));

    // Focus #1 starts slow User A /api/auth/me (authCallCount === 2)
    harness.dispatchWindowEvent('focus');
    // Immediately afterwards, User B logs in & Focus #2 resolves fast (authCallCount === 3)
    currentPets = [PET_B];
    harness.dispatchWindowEvent('focus');
    await harness.flush();

    assert(harness.getText().includes('Test Customer B'), 'Fast User B check wins');
    assert(harness.getText().includes('Test Pet B'), 'User B pet loaded');

    // Now resolve the older stale User A /api/auth/me response!
    slowAuthADeferred.resolve(makeJsonResponse(200, { authenticated: true, user: USER_A }));
    await harness.flush();

    assert(
      harness.getText().includes('Test Customer B') && !harness.getText().includes('Test Customer A'),
      'Stale out-of-order User A response must NOT overwrite newer User B state'
    );
    assert(harness.getText().includes('Test Pet B'), 'Test Pet B remains intact');

    harness.unmount();
    console.log('✓ Test 4 passed: Monotonic sequence guard discards stale out-of-order /api/auth/me response');
  }

  // ------------------------------------------------------------------
  // Test 5: Session invalidated/signed out in Tab 2 returns to Step 3 Sign-In
  // ------------------------------------------------------------------
  {
    let activeUser = USER_A;

    const harness = createBookPageHarness(
      async (url) => {
        if (url === '/api/auth/me') {
          return activeUser
            ? makeJsonResponse(200, { authenticated: true, user: activeUser })
            : makeJsonResponse(401, { authenticated: false, user: null });
        }
        if (url === '/api/pets') {
          return makeJsonResponse(200, { success: true, pets: [PET_A] });
        }
        if (url.startsWith('/api/availability')) {
          return makeJsonResponse(200, { success: true, slots: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
      {
        goodpets_customer_session: JSON.stringify(USER_A),
        goodpets_booking_context: JSON.stringify({
          service: 'grooming',
          species: 'dog',
          dogSize: 'small',
          groomingPackage: 'basic',
          step: 5,
        }),
      }
    );

    await harness.flush();
    assert(harness.getText().includes('Test Pet A'), 'Starts on Step 5 with Test Pet A');

    // Tab 2 signs out
    activeUser = null;
    harness.dispatchWindowEvent('focus');
    await harness.flush();

    assert.strictEqual(
      global.sessionStorage.getItem('goodpets_customer_session'),
      null,
      'sessionStorage auth cleared when session lost'
    );
    const text = harness.getText();
    assert(!text.includes('Test Pet A'), 'Stale pet cleared when signed out');
    assert(text.includes('Sign in to continue') || text.includes('Sign In'), 'Returned to Step 3 sign-in gate');
    assert(harness.findStatusBanner(), 'Session expiry notice shown');

    harness.unmount();
    console.log('✓ Test 5 passed: Session loss in Tab 2 clears user & pets and returns Tab 1 to Step 3 sign-in');
  }

  console.log('\nALL 5 CROSS-TAB SESSION SYNC REGRESSION TESTS PASSED.');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
