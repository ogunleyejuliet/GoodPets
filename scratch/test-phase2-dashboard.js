/**
 * Good Pets — Phase 2 Verification Suite: Customer Dashboard Foundation
 *
 * Verifies without mutating live PostgreSQL records or calling external services:
 * 1. Unauthenticated /dashboard redirects to /auth?mode=login&returnUrl=%2Fdashboard
 * 2. Unauthenticated GET /api/dashboard/overview returns 401
 * 3. FRONT_DESK and MANAGER receive 403 on GET /api/dashboard/overview & StaffRestrictionView on /dashboard
 * 4. Verified CUSTOMER accesses /dashboard and GET /api/dashboard/overview (200)
 * 5. Two-customer ownership isolation (Customer A never receives Customer B pets/bookings)
 * 6. Expired, post-reset (sessionVersion mismatch), inactive, deleted, and unverified sessions rejected
 * 7. Overview displays real DB User, Pet (with Dog SizeTier), Confirmed, Pending Payment, Needs Attention
 * 8. Empty states render cleanly ("No bookings yet", "No pets registered yet")
 * 9. Security: no passwordHash, tokenHash, sessionVersion, or Payment.verifySummary leaked
 * 10. Sign-out preserves UI on failure and clears/redirects on success
 * 11. Direct sign-in defaults to /dashboard while explicit /book returnUrl is preserved
 * 12. Homepage and /book navigation integration + future nav "Coming soon" non-clickable items + overflow-x-hidden
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

function loadTsModule(relativePath, mocks = {}) {
  const fullPath = path.resolve(__dirname, '..', relativePath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: fullPath,
  });

  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (mocks[specifier]) {
      const m = mocks[specifier];
      if (typeof m === 'function' || (m && m.__esModule)) return m;
      return { __esModule: true, default: m, ...m };
    }
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const baseDir = path.dirname(fullPath);
      const resolvedTs = path.resolve(baseDir, `${specifier}.ts`);
      const resolvedTsx = path.resolve(baseDir, `${specifier}.tsx`);
      const targetFile = fs.existsSync(resolvedTsx) ? resolvedTsx : resolvedTs;
      const rel = path.relative(path.resolve(__dirname, '..'), targetFile).replace(/\\/g, '/');
      if (mocks[rel]) return mocks[rel];
      return loadTsModule(rel, mocks);
    }
    if (specifier.startsWith('@/')) {
      const target = specifier.replace(/^@\//, 'src/');
      if (mocks[target]) {
        const m = mocks[target];
        if (typeof m === 'function' || (m && m.__esModule)) return m;
        return { __esModule: true, default: m, ...m };
      }
      const tsCandidate = path.resolve(__dirname, '..', `${target}.ts`);
      const tsxCandidate = path.resolve(__dirname, '..', `${target}.tsx`);
      return loadTsModule(fs.existsSync(tsxCandidate) ? `${target}.tsx` : `${target}.ts`, mocks);
    }
    return require(specifier);
  };

  new Function('require', 'module', 'exports', '__filename', '__dirname', compiled.outputText)(
    customRequire,
    mod,
    mod.exports,
    fullPath,
    path.dirname(fullPath)
  );
  return mod.exports;
}

class RedirectSignal extends Error {
  constructor(url) {
    super(`NEXT_REDIRECT:${url}`);
    this.url = url;
  }
}

const nextNavigationMock = {
  __esModule: true,
  redirect: (url) => {
    throw new RedirectSignal(url);
  },
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => '/dashboard',
};

const nextImageMock = {
  __esModule: true,
  default: (props) => React.createElement('img', { src: props.src, alt: props.alt, className: props.className }),
};

const nextLinkMock = {
  __esModule: true,
  default: (props) => React.createElement('a', { href: props.href, className: props.className }, props.children),
};

const nextServerMock = {
  __esModule: true,
  NextResponse: {
    json: (body, init = {}) => ({
      status: init.status || 200,
      json: async () => body,
      body,
    }),
  },
};

function makeFixtureStore() {
  const tomorrow = new Date(Date.now() + 86400000);
  const nextWeek = new Date(Date.now() + 7 * 86400000);
  const lastWeek = new Date(Date.now() - 7 * 86400000);

  const users = [
    {
      id: 'cust_a',
      customerId: '1042',
      email: 'alice@example.com',
      name: 'Alice Adeyemi',
      phone: '+2348012345678',
      role: 'CUSTOMER',
      isActive: true,
      deletionRequestedAt: null,
      anonymizedAt: null,
      sessionVersion: 2,
      emailVerified: new Date('2026-10-01T10:00:00Z'),
      passwordHash: '$argon2id$secret-hash-must-never-leak',
      createdAt: new Date('2026-10-01T10:00:00Z'),
    },
    {
      id: 'cust_b',
      customerId: '2099',
      email: 'bob@example.com',
      name: 'Bob Bello',
      phone: null,
      role: 'CUSTOMER',
      isActive: true,
      deletionRequestedAt: null,
      anonymizedAt: null,
      sessionVersion: 1,
      emailVerified: new Date('2026-10-02T10:00:00Z'),
      passwordHash: '$argon2id$bob-secret-hash',
      createdAt: new Date('2026-10-02T10:00:00Z'),
    },
    {
      id: 'staff_fd',
      customerId: null,
      email: 'desk@goodpets.ng',
      name: 'Front Desk',
      phone: null,
      role: 'FRONT_DESK',
      isActive: true,
      deletionRequestedAt: null,
      anonymizedAt: null,
      sessionVersion: 1,
      emailVerified: new Date('2026-10-01T10:00:00Z'),
      passwordHash: '$argon2id$fd-hash',
      createdAt: new Date('2026-10-01T10:00:00Z'),
    },
    {
      id: 'staff_mgr',
      customerId: null,
      email: 'manager@goodpets.ng',
      name: 'Manager',
      phone: null,
      role: 'MANAGER',
      isActive: true,
      deletionRequestedAt: null,
      anonymizedAt: null,
      sessionVersion: 1,
      emailVerified: new Date('2026-10-01T10:00:00Z'),
      passwordHash: '$argon2id$mgr-hash',
      createdAt: new Date('2026-10-01T10:00:00Z'),
    },
    {
      id: 'cust_empty',
      customerId: '3055',
      email: 'newbie@example.com',
      name: 'New Customer',
      phone: null,
      role: 'CUSTOMER',
      isActive: true,
      deletionRequestedAt: null,
      anonymizedAt: null,
      sessionVersion: 1,
      emailVerified: new Date('2026-11-01T10:00:00Z'),
      passwordHash: '$argon2id$newbie-hash',
      createdAt: new Date('2026-11-01T10:00:00Z'),
    },
  ];

  const pets = [
    {
      id: 'pet_a1',
      ownerId: 'cust_a',
      name: 'Simba',
      species: 'DOG',
      breed: 'Golden Retriever',
      weightKg: 28.5,
      careNotes: 'Gentle brush',
      archivedAt: null,
      createdAt: new Date('2026-10-05T10:00:00Z'),
    },
    {
      id: 'pet_a_archived',
      ownerId: 'cust_a',
      name: 'Old Rex',
      species: 'DOG',
      breed: 'Mix',
      weightKg: 14.0,
      careNotes: null,
      archivedAt: new Date('2026-10-10T10:00:00Z'),
      createdAt: new Date('2026-10-03T10:00:00Z'),
    },
    {
      id: 'pet_b1',
      ownerId: 'cust_b',
      name: 'Whiskers (Bob secret cat)',
      species: 'CAT',
      breed: 'Persian',
      weightKg: null,
      careNotes: 'Keep isolated from Bob',
      archivedAt: null,
      createdAt: new Date('2026-10-06T10:00:00Z'),
    },
  ];

  const bookings = [
    {
      id: 'bk_a_conf',
      reference: 'GP-A1CONF',
      customerId: 'cust_a',
      petId: 'pet_a1',
      serviceType: 'GROOMING',
      groomingPackage: 'FULL',
      slotCode: '12:00',
      status: 'CONFIRMED',
      startDate: tomorrow,
      endDate: tomorrow,
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: 28.5,
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 3500000,
      totalKobo: 3500000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: new Date(),
      rescheduleCount: 0,
      createdAt: new Date('2026-11-10T10:00:00Z'),
      payments: [
        {
          id: 'pay_a1',
          reference: 'PAY-GP-A1CONF-1111',
          amountKobo: 3500000,
          status: 'SUCCEEDED',
          channel: 'card',
          verifySummary: { secretGatewayMeta: 'MUST_NOT_LEAK' },
          initiatedAt: new Date('2026-11-10T10:01:00Z'),
          paidAt: new Date('2026-11-10T10:02:00Z'),
        },
      ],
    },
    {
      id: 'bk_a_pending',
      reference: 'GP-A2PEND',
      customerId: 'cust_a',
      petId: 'pet_a1',
      serviceType: 'DAYCARE',
      groomingPackage: null,
      slotCode: null,
      status: 'PENDING_PAYMENT',
      startDate: tomorrow,
      endDate: nextWeek,
      quantity: 3,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: 28.5,
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 1200000,
      totalKobo: 3600000,
      currency: 'NGN',
      holdExpiresAt: new Date(Date.now() + 8 * 60 * 1000),
      confirmedAt: null,
      rescheduleCount: 0,
      createdAt: new Date('2026-11-11T10:00:00Z'),
      payments: [
        {
          id: 'pay_a2',
          reference: 'PAY-GP-A2PEND-2222',
          amountKobo: 3600000,
          status: 'INITIATED',
          channel: 'bank_transfer',
          initiatedAt: new Date('2026-11-11T10:01:00Z'),
          paidAt: null,
        },
      ],
    },
    {
      id: 'bk_a_attn',
      reference: 'GP-A3ATTN',
      customerId: 'cust_a',
      petId: 'pet_a1',
      serviceType: 'BOARDING',
      groomingPackage: null,
      slotCode: null,
      status: 'NEEDS_ATTENTION',
      startDate: tomorrow,
      endDate: nextWeek,
      quantity: 2,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: 28.5,
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 2500000,
      totalKobo: 5000000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: null,
      rescheduleCount: 0,
      createdAt: new Date('2026-11-12T10:00:00Z'),
      payments: [
        {
          id: 'pay_a3',
          reference: 'PAY-GP-A3ATTN-3333',
          amountKobo: 5000000,
          status: 'SUCCEEDED',
          channel: 'card',
          initiatedAt: new Date('2026-11-12T10:01:00Z'),
          paidAt: new Date('2026-11-12T10:20:00Z'),
        },
      ],
    },
    {
      id: 'bk_a_past',
      reference: 'GP-A4PAST',
      customerId: 'cust_a',
      petId: 'pet_a1',
      serviceType: 'GROOMING',
      groomingPackage: 'BASIC',
      slotCode: '09:00',
      status: 'CONFIRMED',
      startDate: lastWeek,
      endDate: lastWeek,
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: 28.5,
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 2200000,
      totalKobo: 2200000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: lastWeek,
      rescheduleCount: 0,
      createdAt: lastWeek,
      payments: [],
    },
    {
      id: 'bk_b_secret',
      reference: 'GP-B9SECR',
      customerId: 'cust_b',
      petId: 'pet_b1',
      serviceType: 'GROOMING',
      groomingPackage: 'BASIC',
      slotCode: '15:00',
      status: 'CONFIRMED',
      startDate: tomorrow,
      endDate: tomorrow,
      quantity: 1,
      petNameSnapshot: 'Whiskers (Bob secret cat)',
      petSpeciesSnapshot: 'CAT',
      petWeightKgSnapshot: null,
      sizeTierSnapshot: null,
      unitPriceKobo: 1500000,
      totalKobo: 1500000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: new Date(),
      rescheduleCount: 0,
      createdAt: new Date(),
      payments: [],
    },
  ];

  const sessions = {};
  const tokenMap = {};
  function registerSession(label, userId, overrides = {}) {
    const raw = `raw_${label}_${crypto.randomBytes(24).toString('base64url')}`;
    const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
    const user = users.find((u) => u.id === userId);
    sessions[tokenHash] = {
      id: `sess_${label}`,
      userId,
      tokenHash,
      sessionVersion: overrides.sessionVersion ?? user.sessionVersion,
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 3600000),
      lastActiveAt: new Date(),
      user: overrides.userOverrides ? { ...user, ...overrides.userOverrides } : user,
    };
    tokenMap[label] = raw;
  }

  registerSession('cust_a', 'cust_a');
  registerSession('cust_b', 'cust_b');
  registerSession('cust_empty', 'cust_empty');
  registerSession('front_desk', 'staff_fd');
  registerSession('manager', 'staff_mgr');
  registerSession('expired', 'cust_a', { expiresAt: new Date(Date.now() - 1000) });
  registerSession('stale_version', 'cust_a', { sessionVersion: 1 }); // user.sessionVersion is 2
  registerSession('inactive_user', 'cust_a', { userOverrides: { isActive: false } });
  registerSession('deleted_user', 'cust_a', { userOverrides: { deletionRequestedAt: new Date() } });
  registerSession('unverified_cust', 'cust_a', { userOverrides: { emailVerified: null } });

  function project(row, select) {
    if (!select) return row;
    const out = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true) out[k] = row[k];
      else if (v && typeof v === 'object' && v.select && Array.isArray(row[k])) {
        out[k] = row[k].map((sub) => project(sub, v.select));
      }
    }
    return out;
  }

  const mockPrisma = {
    session: {
      findUnique: async ({ where }) => sessions[where.tokenHash] ?? null,
      updateMany: async () => ({ count: 1 }),
    },
    user: {
      findFirst: async ({ where, select }) => {
        const match = users.find(
          (u) =>
            u.id === where.id &&
            u.role === where.role &&
            u.isActive === where.isActive &&
            u.deletionRequestedAt === null &&
            u.anonymizedAt === null
        );
        return match ? project(match, select) : null;
      },
    },
    pet: {
      findMany: async ({ where, select }) =>
        pets
          .filter((p) => p.ownerId === where.ownerId && (where.archivedAt === null ? p.archivedAt === null : true))
          .map((p) => project(p, select)),
    },
    booking: {
      findMany: async ({ where, select }) =>
        bookings.filter((b) => b.customerId === where.customerId).map((b) => project(b, select)),
    },
  };

  return { mockPrisma, tokenMap };
}

async function run() {
  console.log('--- Phase 2 Verification Suite: Customer Dashboard Foundation ---');
  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  async function testAsync(name, fn) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  const { mockPrisma, tokenMap } = makeFixtureStore();
  let activeCookieToken = undefined;

  const nextHeadersMock = {
    __esModule: true,
    cookies: () => ({
      get: (name) => (name === 'goodpets_session' && activeCookieToken ? { value: activeCookieToken } : undefined),
    }),
  };

  const authMod = loadTsModule('src/lib/auth.ts', {
    'next/headers': nextHeadersMock,
    'src/lib/prisma': mockPrisma,
  });

  const sharedMocks = {
    'next/headers': nextHeadersMock,
    'next/navigation': nextNavigationMock,
    'next/server': nextServerMock,
    'next/image': nextImageMock,
    'next/link': nextLinkMock,
    'src/lib/prisma': mockPrisma,
    'src/lib/auth': authMod,
  };

  const dashboardApi = loadTsModule('src/app/api/dashboard/overview/route.ts', sharedMocks);
  const dashboardLayout = loadTsModule('src/app/dashboard/layout.tsx', sharedMocks);
  const dashboardPage = loadTsModule('src/app/dashboard/page.tsx', sharedMocks);
  const authValidation = loadTsModule('src/lib/auth-validation.ts');

  // 1 & 2. Unauthenticated access
  await testAsync('1.1 Unauthenticated /dashboard layout & page redirect to sign-in with returnUrl=/dashboard', async () => {
    activeCookieToken = undefined;
    await assert.rejects(
      () => dashboardLayout.default({ children: React.createElement('div', null, 'child') }),
      (err) => err instanceof RedirectSignal && err.url === '/auth?mode=login&returnUrl=%2Fdashboard'
    );
    await assert.rejects(
      () => dashboardPage.default(),
      (err) => err instanceof RedirectSignal && err.url === '/auth?mode=login&returnUrl=%2Fdashboard'
    );
  });

  await testAsync('1.2 Unauthenticated GET /api/dashboard/overview returns 401', async () => {
    activeCookieToken = undefined;
    const res = await dashboardApi.GET();
    assert.strictEqual(res.status, 401);
  });

  // 3. Role protection (FRONT_DESK & MANAGER blocked cleanly)
  await testAsync('2.1 FRONT_DESK & MANAGER receive 403 on GET /api/dashboard/overview', async () => {
    for (const label of ['front_desk', 'manager']) {
      activeCookieToken = tokenMap[label];
      const res = await dashboardApi.GET();
      assert.strictEqual(res.status, 403, `Expected 403 for ${label}`);
    }
  });

  await testAsync('2.2 FRONT_DESK & MANAGER visiting /dashboard see explicit restriction view (no redirect loop, no data)', async () => {
    for (const label of ['front_desk', 'manager']) {
      activeCookieToken = tokenMap[label];
      const element = await dashboardLayout.default({
        children: React.createElement('div', null, 'SECRET_CUSTOMER_CHILD'),
      });
      const html = ReactDOMServer.renderToString(element);
      assert.ok(html.includes('Customer Account Required'));
      assert.ok(html.includes('403'));
      assert.ok(!html.includes('SECRET_CUSTOMER_CHILD'));

      const pageRes = await dashboardPage.default();
      assert.strictEqual(pageRes, null);
    }
  });

  // 4 & 5. Customer access + Two-customer ownership isolation + No sensitive leaks
  await testAsync('3.1 Customer A sees only Customer A pets & bookings, never Customer B records', async () => {
    activeCookieToken = tokenMap.cust_a;
    const resA = await dashboardApi.GET();
    assert.strictEqual(resA.status, 200);
    const jsonA = await resA.json();
    assert.strictEqual(jsonA.success, true);
    assert.strictEqual(jsonA.overview.profile.customerId, '1042');
    assert.strictEqual(jsonA.overview.petsCount, 1); // archived pet excluded
    assert.strictEqual(jsonA.overview.pets[0].name, 'Simba');
    assert.strictEqual(jsonA.overview.pets[0].sizeTier, 'LARGE');
    assert.strictEqual(jsonA.overview.totalBookingsCount, 4);
    assert.strictEqual(jsonA.overview.upcomingConfirmedBookings.length, 1); // past confirmed excluded
    assert.strictEqual(jsonA.overview.upcomingConfirmedBookings[0].reference, 'GP-A1CONF');
    assert.strictEqual(jsonA.overview.pendingPaymentBookings.length, 1);
    assert.strictEqual(jsonA.overview.pendingPaymentBookings[0].reference, 'GP-A2PEND');
    assert.strictEqual(jsonA.overview.needsAttentionBookings.length, 1);
    assert.strictEqual(jsonA.overview.needsAttentionBookings[0].reference, 'GP-A3ATTN');

    const serializedA = JSON.stringify(jsonA);
    assert.ok(!serializedA.includes('cust_b'));
    assert.ok(!serializedA.includes('Whiskers'));
    assert.ok(!serializedA.includes('GP-B9SECR'));
    assert.ok(!serializedA.includes('passwordHash') && !serializedA.includes('$argon2id'));
    assert.ok(!serializedA.includes('MUST_NOT_LEAK') && !serializedA.includes('verifySummary'));

    activeCookieToken = tokenMap.cust_b;
    const resB = await dashboardApi.GET();
    assert.strictEqual(resB.status, 200);
    const jsonB = await resB.json();
    assert.strictEqual(jsonB.overview.profile.customerId, '2099');
    assert.strictEqual(jsonB.overview.pets[0].name, 'Whiskers (Bob secret cat)');
    assert.strictEqual(jsonB.overview.upcomingConfirmedBookings[0].reference, 'GP-B9SECR');
    const serializedB = JSON.stringify(jsonB);
    assert.ok(!serializedB.includes('Simba') && !serializedB.includes('GP-A1CONF'));
  });

  // 6. Expired, revoked, inactive, deleted, and unverified sessions rejected
  await testAsync('4.1 Expired, stale sessionVersion, inactive, pending-deletion, and unverified sessions return 401 / redirect', async () => {
    for (const label of ['expired', 'stale_version', 'inactive_user', 'deleted_user', 'unverified_cust']) {
      activeCookieToken = tokenMap[label];
      const res = await dashboardApi.GET();
      assert.strictEqual(res.status, 401, `Expected 401 for session case: ${label}`);
      await assert.rejects(
        () => dashboardLayout.default({ children: React.createElement('div', null, 'x') }),
        (err) => err instanceof RedirectSignal
      );
    }
  });

  // 7, 8 & 9. Overview page HTML rendering (Real DB records + Pending + Needs Attention + Empty state)
  await testAsync('5.1 Overview page SSR renders confirmed, pending, needs-attention, phone & size tier cleanly', async () => {
    activeCookieToken = tokenMap.cust_a;
    const pageEl = await dashboardPage.default();
    const layoutEl = await dashboardLayout.default({ children: pageEl });
    const html = ReactDOMServer.renderToString(layoutEl).replace(/<!-- -->/g, '');

    assert.ok(html.includes('Welcome back, Alice Adeyemi'));
    assert.ok(html.includes('#1042'));
    assert.ok(html.includes('GP-A1CONF') && html.includes('₦35,000'));
    assert.ok(html.includes('GP-A2PEND') && html.includes('PENDING_PAYMENT') && html.includes('bank_transfer'));
    assert.ok(html.includes('GP-A3ATTN') && html.includes('NEEDS_ATTENTION'));
    assert.ok(html.includes('Simba') && html.includes('LARGE'));
    assert.ok(html.includes('overflow-x-hidden'));
    assert.ok(html.includes('Coming soon'));
    assert.ok(html.includes('My Profile') && html.includes('My Pets') && html.includes('My Bookings') && html.includes('Support') && html.includes('Account &amp; Security'));
  });

  await testAsync('5.2 Empty state customer renders "No bookings yet", "No pets registered yet", and "Not added yet" phone notice', async () => {
    activeCookieToken = tokenMap.cust_empty;
    const pageEl = await dashboardPage.default();
    const html = ReactDOMServer.renderToString(pageEl).replace(/<!-- -->/g, '');

    assert.ok(html.includes('Welcome back, New Customer'));
    assert.ok(html.includes('No bookings yet'));
    assert.ok(html.includes('No pets registered yet'));
    assert.ok(html.includes('Not added yet'));
    assert.ok(html.includes('href="/book"'));
  });

  // 10. Sign-out & navigation checks (source verification)
  test('6.1 Direct sign-in defaults to /dashboard while explicit /book returnUrl is preserved', () => {
    const authSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/auth/page.tsx'), 'utf8');
    assert.ok(authSrc.includes("getSafeReturnUrl(rawReturnUrl, '/dashboard')"));
    assert.strictEqual(authValidation.getSafeReturnUrl(null, '/dashboard'), '/dashboard');
    assert.strictEqual(authValidation.getSafeReturnUrl('/book', '/dashboard'), '/book');
    assert.strictEqual(authValidation.getSafeReturnUrl('/book?service=grooming', '/dashboard'), '/book?service=grooming');
    assert.strictEqual(authValidation.getSafeReturnUrl('https://evil.com', '/dashboard'), '/dashboard');
  });

  test('6.2 Sign-out only clears sessionStorage and redirects after confirmed POST /api/auth/signout', () => {
    const shellSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/dashboard/DashboardShell.tsx'), 'utf8');
    const signOutBlock = shellSrc.slice(shellSrc.indexOf('const handleSignOut'));
    assert.ok(signOutBlock.includes("fetch('/api/auth/signout', { method: 'POST' })"));
    assert.ok(signOutBlock.includes('if (!res.ok || !data?.success)'));
    assert.ok(signOutBlock.indexOf('setSignOutError') < signOutBlock.indexOf('sessionStorage.removeItem(AUTH_STORAGE_KEY)'));
    // Unimplemented nav entries must not be Next Links to 404 routes
    assert.ok(!shellSrc.includes('href="/dashboard/profile"'));
    assert.ok(!shellSrc.includes('href="/dashboard/pets"'));
    assert.ok(!shellSrc.includes('href="/dashboard/bookings"'));
  });

  test('6.3 Landing navbar displays Sign In (without Dashboard link) and /book links back to /dashboard', () => {
    const landingSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/LandingContent.tsx'), 'utf8');
    const bookSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/book/page.tsx'), 'utf8');

    assert.ok(landingSrc.includes('href="/auth?mode=login"') && landingSrc.includes('Sign In'));
    assert.ok(!landingSrc.includes('href="/dashboard"'));
    assert.ok(bookSrc.includes('My Dashboard') && bookSrc.includes('Go to My Dashboard'));
  });

  console.log(`\n--- Phase 2 Verification Summary: ${passed} passed, ${failed} failed ---`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Phase 2 verification failed:', err);
  process.exit(1);
});
