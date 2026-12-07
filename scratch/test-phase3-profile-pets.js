/**
 * Good Pets — Phase 3 Verification Suite: Customer Profile & Pet Management
 *
 * Self-contained offline verification using in-memory Prisma & Next.js mocks
 * (never connects to or mutates the live PostgreSQL database).
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

process.env.AUTH_SECRET = 'phase3-test-secret-key-at-least-32-chars-long';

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
  usePathname: () => '/dashboard/pets',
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
      headers: new Map(Object.entries(init.headers || {})),
      json: async () => body,
      body,
    }),
  },
};

class DecimalMock {
  constructor(val) {
    this.value = Number(val);
  }
  valueOf() {
    return this.value;
  }
  toString() {
    return String(this.value);
  }
}

const prismaClientMock = {
  __esModule: true,
  Prisma: {
    Decimal: DecimalMock,
  },
  ServiceType: { GROOMING: 'GROOMING', DAYCARE: 'DAYCARE', BOARDING: 'BOARDING' },
  GroomingPackage: { BASIC: 'BASIC', FULL: 'FULL', PREMIUM: 'PREMIUM' },
  Species: { DOG: 'DOG', CAT: 'CAT' },
};

function makeRequest(url, method = 'GET', body = undefined, headers = {}) {
  const defaultHeaders = {
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
    'x-test-client-ip': '198.51.100.10',
    ...headers,
  };
  const headerMap = new Map(
    Object.entries(defaultHeaders)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k.toLowerCase(), String(v)])
  );
  const parsedUrl = new URL(url, 'http://localhost:3000');
  return {
    method,
    url: parsedUrl.toString(),
    nextUrl: parsedUrl,
    headers: {
      get: (name) => headerMap.get(name.toLowerCase()) ?? null,
    },
    json: async () => {
      if (body === '__INVALID_JSON__') throw new SyntaxError('Unexpected token');
      return body;
    },
  };
}

function createFixtureStore() {
  const now = new Date();
  const future = new Date(now.getTime() + 7 * 86400000);

  const users = [
    {
      id: 'cust_a',
      customerId: '1042',
      email: 'alice@example.com',
      emailVerified: now,
      name: 'Alice Adeyemi',
      phone: null, // starts with no phone!
      role: 'CUSTOMER',
      isActive: true,
      sessionVersion: 1,
      deletionRequestedAt: null,
      anonymizedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'cust_b',
      customerId: '2099',
      email: 'bob@example.com',
      emailVerified: now,
      name: 'Bob Bello',
      phone: '+2348099998888',
      role: 'CUSTOMER',
      isActive: true,
      sessionVersion: 1,
      deletionRequestedAt: null,
      anonymizedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'staff_fd',
      customerId: null,
      email: 'desk@goodpets.ng',
      emailVerified: null,
      name: 'Tola FrontDesk',
      phone: '+2348011112222',
      role: 'FRONT_DESK',
      isActive: true,
      sessionVersion: 1,
      deletionRequestedAt: null,
      anonymizedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'staff_mgr',
      customerId: null,
      email: 'manager@goodpets.ng',
      emailVerified: null,
      name: 'Chidi Manager',
      phone: '+2348033334444',
      role: 'MANAGER',
      isActive: true,
      sessionVersion: 1,
      deletionRequestedAt: null,
      anonymizedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const sessions = [];
  const rateLimits = new Map();
  let petSeq = 10;

  const pets = [
    {
      id: 'pet_a_unbooked',
      ownerId: 'cust_a',
      name: 'Simba',
      species: 'DOG',
      breed: 'Golden Retriever',
      weightKg: null, // missing dog weight
      careNotes: 'Gentle brush please',
      archivedAt: null,
      createdAt: new Date(now.getTime() - 2000),
      updatedAt: now,
    },
    {
      id: 'pet_a_booked',
      ownerId: 'cust_a',
      name: 'Coco',
      species: 'CAT',
      breed: 'Siamese',
      weightKg: new DecimalMock(4.2),
      careNotes: null,
      archivedAt: null,
      createdAt: new Date(now.getTime() - 4000),
      updatedAt: now,
    },
    {
      id: 'pet_b_secret',
      ownerId: 'cust_b',
      name: 'Whiskers',
      species: 'CAT',
      breed: 'Persian',
      weightKg: new DecimalMock(5.1),
      careNotes: 'Private notes',
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const bookings = [
    {
      id: 'bk_coco_hist',
      reference: 'GP-HIST01',
      idempotencyKey: 'idem_hist_1',
      customerId: 'cust_a',
      petId: 'pet_a_booked',
      serviceType: 'BOARDING',
      groomingPackage: null,
      slotCode: null,
      status: 'CONFIRMED',
      startDate: new Date('2026-10-01T00:00:00.000Z'),
      endDate: new Date('2026-10-03T00:00:00.000Z'),
      quantity: 2,
      petNameSnapshot: 'Coco',
      petSpeciesSnapshot: 'CAT',
      petWeightKgSnapshot: new DecimalMock(4.2),
      sizeTierSnapshot: null,
      unitPriceKobo: 2500000,
      totalKobo: 5000000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: now,
      rescheduleCount: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const capacityUnits = [];
  const bookingUnits = [];
  const closures = [];
  const priceItems = [
    { priceKey: 'DAYCARE', serviceType: 'DAYCARE', species: null, groomingPackage: null, sizeTier: null, amountKobo: 1200000, isActive: true },
    { priceKey: 'BOARDING', serviceType: 'BOARDING', species: null, groomingPackage: null, sizeTier: null, amountKobo: 2500000, isActive: true },
    { priceKey: 'GROOMING:DOG:SMALL:BASIC', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'SMALL', amountKobo: 1200000, isActive: true },
    { priceKey: 'GROOMING:DOG:MEDIUM:BASIC', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'MEDIUM', amountKobo: 1600000, isActive: true },
    { priceKey: 'GROOMING:DOG:LARGE:BASIC', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'LARGE', amountKobo: 2000000, isActive: true },
    { priceKey: 'GROOMING:CAT:BASIC', serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'BASIC', sizeTier: null, amountKobo: 1200000, isActive: true },
  ];
  const serviceConfigs = [
    { serviceType: 'GROOMING', defaultCapacity: 2, slotTimes: ['09:00', '12:00', '15:00'], opensAt: '08:00', closesAt: '20:00' },
    { serviceType: 'DAYCARE', defaultCapacity: 20, slotTimes: ['DAY'], opensAt: '08:00', closesAt: '20:00' },
    { serviceType: 'BOARDING', defaultCapacity: 16, slotTimes: ['NIGHT'], opensAt: '20:00', closesAt: '08:00' },
  ];

  const db = {
    rateLimits,
    capacityUnits,
    bookings,
    pets,
    users,
    user: {
      findFirst: async ({ where }) => {
        const match = users.find((u) => {
          if (where.id && u.id !== where.id) return false;
          if (where.role && u.role !== where.role) return false;
          if (where.isActive !== undefined && u.isActive !== where.isActive) return false;
          if ('deletionRequestedAt' in where && u.deletionRequestedAt !== where.deletionRequestedAt) return false;
          if ('anonymizedAt' in where && u.anonymizedAt !== where.anonymizedAt) return false;
          return true;
        });
        return match ? { ...match } : null;
      },
      findUnique: async ({ where }) => {
        const match = users.find((u) => (where.id ? u.id === where.id : u.email === where.email));
        return match ? { ...match } : null;
      },
      update: async ({ where, data }) => {
        const idx = users.findIndex((u) => u.id === where.id);
        if (idx === -1) throw new Error('User not found');
        users[idx] = {
          ...users[idx],
          ...data,
          updatedAt: new Date(),
        };
        return { ...users[idx] };
      },
    },
    session: {
      create: async ({ data }) => {
        const row = { id: `sess_${sessions.length + 1}`, ...data };
        sessions.push(row);
        return row;
      },
      findUnique: async ({ where }) => {
        const s = sessions.find((item) => item.tokenHash === where.tokenHash);
        if (!s) return null;
        const u = users.find((user) => user.id === s.userId);
        return { ...s, user: u ? { ...u } : null };
      },
      updateMany: async () => ({ count: 1 }),
      deleteMany: async () => ({ count: 0 }),
    },
    pet: {
      findMany: async ({ where, include }) => {
        const list = pets
          .filter((p) => {
            if (where.ownerId && p.ownerId !== where.ownerId) return false;
            if ('archivedAt' in where && where.archivedAt === null && p.archivedAt !== null) return false;
            return true;
          })
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((p) => {
            const copy = { ...p };
            if (include?._count?.select?.bookings) {
              copy._count = { bookings: bookings.filter((b) => b.petId === p.id).length };
            }
            return copy;
          });
        return list;
      },
      findFirst: async ({ where, include }) => {
        const p = pets.find((item) => {
          if (where.id && item.id !== where.id) return false;
          if (where.ownerId && item.ownerId !== where.ownerId) return false;
          if ('archivedAt' in where && where.archivedAt === null && item.archivedAt !== null) return false;
          return true;
        });
        if (!p) return null;
        const copy = { ...p };
        if (include?._count?.select?.bookings) {
          copy._count = { bookings: bookings.filter((b) => b.petId === p.id).length };
        }
        return copy;
      },
      create: async ({ data }) => {
        const row = {
          id: `pet_${++petSeq}`,
          ownerId: data.ownerId,
          name: data.name,
          species: data.species,
          breed: data.breed ?? null,
          weightKg: data.weightKg ?? null,
          careNotes: data.careNotes ?? null,
          archivedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        pets.push(row);
        return { ...row };
      },
      update: async ({ where, data }) => {
        const idx = pets.findIndex((p) => p.id === where.id);
        if (idx === -1) throw new Error('Pet not found');
        pets[idx] = {
          ...pets[idx],
          ...data,
          updatedAt: new Date(),
        };
        return { ...pets[idx] };
      },
    },
    booking: {
      findUnique: async ({ where }) => {
        if (where.customerId_idempotencyKey) {
          return (
            bookings.find(
              (b) =>
                b.customerId === where.customerId_idempotencyKey.customerId &&
                b.idempotencyKey === where.customerId_idempotencyKey.idempotencyKey
            ) || null
          );
        }
        if (where.reference) {
          return bookings.find((b) => b.reference === where.reference) || null;
        }
        return null;
      },
      findFirst: async ({ where }) => {
        return (
          bookings.find((b) => {
            if (where.petId && b.petId !== where.petId) return false;
            return false; // no active overlapping hold unless needed
          }) || null
        );
      },
      findMany: async ({ where }) => {
        return bookings
          .filter((b) => {
            if (where?.customerId && b.customerId !== where.customerId) return false;
            return true;
          })
          .map((b) => ({ ...b, payments: [] }));
      },
      count: async ({ where }) => {
        return bookings.filter((b) => {
          if (where.petId && b.petId !== where.petId) return false;
          if (where.customerId && b.customerId !== where.customerId) return false;
          if (where.status && b.status !== where.status) return false;
          return true;
        }).length;
      },
      create: async ({ data }) => {
        const row = {
          id: `bk_${bookings.length + 1}`,
          ...data,
          confirmedAt: null,
          rescheduleCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        bookings.push(row);
        return { ...row };
      },
    },
    bookingUnit: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      createMany: async ({ data }) => {
        bookingUnits.push(...data);
        return { count: data.length };
      },
    },
    capacityUnit: {
      upsert: async ({ where, create }) => {
        const key = where.serviceType_serviceDate_slotCode;
        let existing = capacityUnits.find(
          (c) =>
            c.serviceType === key.serviceType &&
            c.serviceDate.getTime() === key.serviceDate.getTime() &&
            c.slotCode === key.slotCode
        );
        if (!existing) {
          existing = { id: `cap_${capacityUnits.length + 1}`, ...create };
          capacityUnits.push(existing);
        }
        return existing;
      },
      findMany: async () => [],
    },
    closure: {
      findMany: async () => closures,
    },
    serviceConfig: {
      findUnique: async ({ where }) => serviceConfigs.find((s) => s.serviceType === where.serviceType) || null,
    },
    priceItem: {
      findUnique: async ({ where }) => priceItems.find((p) => p.priceKey === where.priceKey) || null,
      findMany: async () => priceItems,
    },
    rateLimit: {
      findUnique: async ({ where }) => rateLimits.get(where.key) || null,
      deleteMany: async () => ({ count: 0 }),
    },
    $executeRaw: async (strings, ...values) => {
      const sql = strings.join('?');
      if (sql.includes('INSERT INTO "RateLimit"')) {
        const [key, windowStart] = values;
        const existing = rateLimits.get(key);
        if (!existing || existing.windowStart.getTime() !== windowStart.getTime()) {
          rateLimits.set(key, { key, windowStart, count: 1 });
          return 1;
        }
        existing.count += 1;
        return 1;
      }
      if (sql.includes('UPDATE "RateLimit"') && sql.includes('"count" <')) {
        const [key, limit] = values;
        const row = rateLimits.get(key);
        if (!row || row.count >= limit) return 0;
        row.count += 1;
        return 1;
      }
      if (sql.includes('UPDATE "CapacityUnit"') && sql.includes('"reserved" + 1')) {
        const [id] = values;
        const cap = capacityUnits.find((c) => c.id === id);
        if (!cap || cap.reserved + 1 > cap.capacity) return 0;
        cap.reserved += 1;
        return 1;
      }
      return 1;
    },
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join('?');
      if (sql.includes('INSERT INTO "RateLimit"')) {
        const key = values[0];
        const windowSeconds = Number(values[1]) || 3600;
        const now = new Date();
        const existing = rateLimits.get(key);
        if (!existing || existing.windowStart.getTime() + windowSeconds * 1000 <= now.getTime()) {
          const row = { key, windowStart: now, count: 1 };
          rateLimits.set(key, row);
          return [{ count: 1, windowStart: row.windowStart, retryAfterSeconds: windowSeconds }];
        }
        existing.count += 1;
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((existing.windowStart.getTime() + windowSeconds * 1000 - now.getTime()) / 1000)
        );
        return [{ count: existing.count, windowStart: existing.windowStart, retryAfterSeconds }];
      }
      return [];
    },
    $transaction: async (fn) => fn(db),
  };

  return db;
}

async function runSuite() {
  console.log('--- Phase 3 Verification Suite: Customer Profile & Pet Management ---');
  let passed = 0;
  let failed = 0;

  async function testCase(name, fn) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      failed++;
    }
  }

  const db = createFixtureStore();
  let activeCookieToken = undefined;
  const nextHeadersMock = {
    __esModule: true,
    cookies: () => ({
      get: (name) =>
        name === 'goodpets_session' && activeCookieToken ? { value: activeCookieToken } : undefined,
    }),
  };

  const authMod = loadTsModule('src/lib/auth.ts', {
    'next/headers': nextHeadersMock,
    'src/lib/prisma': db,
  });

  const sharedMocks = {
    'next/headers': nextHeadersMock,
    'next/navigation': nextNavigationMock,
    'next/server': nextServerMock,
    'next/image': nextImageMock,
    'next/link': nextLinkMock,
    '@prisma/client': prismaClientMock,
    'src/lib/prisma': db,
    'src/lib/auth': authMod,
  };

  const profileValidations = loadTsModule('src/lib/validations/profile.ts', sharedMocks);
  const petValidations = loadTsModule('src/lib/validations/pet.ts', sharedMocks);
  const profileApi = loadTsModule('src/app/api/profile/route.ts', sharedMocks);
  const petsApi = loadTsModule('src/app/api/pets/route.ts', sharedMocks);
  const petByIdApi = loadTsModule('src/app/api/pets/[id]/route.ts', sharedMocks);
  const petArchiveApi = loadTsModule('src/app/api/pets/[id]/archive/route.ts', sharedMocks);
  const petUnarchiveApi = loadTsModule('src/app/api/pets/[id]/unarchive/route.ts', sharedMocks);
  const bookingsReviewApi = loadTsModule('src/app/api/bookings/review/route.ts', sharedMocks);
  const bookingsApi = loadTsModule('src/app/api/bookings/route.ts', sharedMocks);
  const paymentsInitApi = loadTsModule('src/app/api/payments/initialize/route.ts', sharedMocks);
  const capacityMod = loadTsModule('src/lib/capacity.ts', sharedMocks);
  const dashboardLayout = loadTsModule('src/app/dashboard/layout.tsx', sharedMocks);
  const dashboardPage = loadTsModule('src/app/dashboard/page.tsx', sharedMocks);
  const dashboardProfilePage = loadTsModule('src/app/dashboard/profile/page.tsx', sharedMocks);
  const dashboardPetsPage = loadTsModule('src/app/dashboard/pets/page.tsx', sharedMocks);
  const dashboardShell = loadTsModule('src/app/dashboard/DashboardShell.tsx', sharedMocks);

  const tokens = {};
  for (const u of db.users) {
    const s = await authMod.createUserSession({ id: u.id, role: u.role, sessionVersion: u.sessionVersion });
    tokens[u.id] = s.rawToken;
  }

  // 1. Authorization: 401 unauthenticated and 403 for FRONT_DESK & MANAGER
  await testCase('1.1 Unauthenticated requests return 401 across profile, pets, booking, and payment routes', async () => {
    activeCookieToken = undefined;
    assert.strictEqual((await profileApi.GET()).status, 401);
    assert.strictEqual((await profileApi.PATCH(makeRequest('/api/profile', 'PATCH', { name: 'A B', phone: '08031234567' }))).status, 401);
    assert.strictEqual((await petsApi.GET()).status, 401);
    assert.strictEqual((await petsApi.POST(makeRequest('/api/pets', 'POST', { name: 'Rex', species: 'DOG' }))).status, 401);
    assert.strictEqual((await petByIdApi.GET(makeRequest('/api/pets/pet_a_unbooked'), { params: { id: 'pet_a_unbooked' } })).status, 401);
    assert.strictEqual((await petByIdApi.PATCH(makeRequest('/api/pets/pet_a_unbooked', 'PATCH', { name: 'Rex' }), { params: { id: 'pet_a_unbooked' } })).status, 401);
    assert.strictEqual((await petArchiveApi.POST(makeRequest('/api/pets/pet_a_unbooked/archive', 'POST'), { params: { id: 'pet_a_unbooked' } })).status, 401);
    assert.strictEqual((await petUnarchiveApi.POST(makeRequest('/api/pets/pet_a_unbooked/unarchive', 'POST'), { params: { id: 'pet_a_unbooked' } })).status, 401);
    assert.strictEqual((await bookingsReviewApi.POST(makeRequest('/api/bookings/review', 'POST', {}))).status, 401);
    assert.strictEqual((await bookingsApi.POST(makeRequest('/api/bookings', 'POST', { idempotencyKey: 'k1' }))).status, 401);
    assert.strictEqual((await paymentsInitApi.POST(makeRequest('/api/payments/initialize', 'POST', { bookingReference: 'GP-HIST01' }))).status, 401);
  });

  await testCase('1.2 FRONT_DESK & MANAGER receive 403 on all customer-only endpoints', async () => {
    for (const staffId of ['staff_fd', 'staff_mgr']) {
      activeCookieToken = tokens[staffId];
      assert.strictEqual((await profileApi.GET()).status, 403);
      assert.strictEqual((await profileApi.PATCH(makeRequest('/api/profile', 'PATCH', { name: 'Staff Name', phone: '08031234567' }))).status, 403);
      assert.strictEqual((await petsApi.GET()).status, 403);
      assert.strictEqual((await petsApi.POST(makeRequest('/api/pets', 'POST', { name: 'Rex', species: 'DOG' }))).status, 403);
      assert.strictEqual((await petByIdApi.GET(makeRequest('/api/pets/pet_a_unbooked'), { params: { id: 'pet_a_unbooked' } })).status, 403);
      assert.strictEqual((await petByIdApi.PATCH(makeRequest('/api/pets/pet_a_unbooked', 'PATCH', { name: 'Rex' }), { params: { id: 'pet_a_unbooked' } })).status, 403);
      assert.strictEqual((await petArchiveApi.POST(makeRequest('/api/pets/pet_a_unbooked/archive', 'POST'), { params: { id: 'pet_a_unbooked' } })).status, 403);
      assert.strictEqual((await petUnarchiveApi.POST(makeRequest('/api/pets/pet_a_unbooked/unarchive', 'POST'), { params: { id: 'pet_a_unbooked' } })).status, 403);
      assert.strictEqual((await bookingsReviewApi.POST(makeRequest('/api/bookings/review', 'POST', {}))).status, 403);
      assert.strictEqual((await bookingsApi.POST(makeRequest('/api/bookings', 'POST', { idempotencyKey: 'k1' }))).status, 403);
      assert.strictEqual((await paymentsInitApi.POST(makeRequest('/api/payments/initialize', 'POST', { bookingReference: 'GP-HIST01' }))).status, 403);
    }
  });

  // 2. Profile: Phone normalization, validation, protected field rejection, isolation
  await testCase('2.1 Nigerian phone validation normalizes 070/080/081/090/091 and +234 formats and rejects foreign/invalid numbers', async () => {
    const validCases = [
      ['0803 123 4567', '+2348031234567'],
      ['0701-555-0192', '+2347015550192'],
      ['(0812) 345 6789', '+2348123456789'],
      ['09091234567', '+2349091234567'],
      ['0916 000 1122', '+2349160001122'],
      ['+234 803 123 4567', '+2348031234567'],
      ['+234-901-234-5678', '+2349012345678'],
    ];
    for (const [input, expected] of validCases) {
      const res = profileValidations.normalizeNigerianPhone(input);
      assert.strictEqual(res.ok, true, `Expected valid Nigerian phone for ${input}`);
      assert.strictEqual(res.e164, expected);
    }

    const invalidCases = [
      '',
      '   ',
      '+14155551234',
      '+447911123456',
      '+233201234567',
      '080123456',
      '080123456789',
      '01012345678',
      '+23480123456',
      '+23408031234567',
      '0803-abc-4567',
    ];
    for (const bad of invalidCases) {
      const res = profileValidations.normalizeNigerianPhone(bad);
      assert.strictEqual(res.ok, false, `Expected rejection for ${bad}`);
    }
  });

  await testCase('2.2 Customer without a phone number can complete booking review and create a booking', async () => {
    activeCookieToken = tokens.cust_a; // Alice currently has phone: null
    const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0];

    const revRes = await bookingsReviewApi.POST(
      makeRequest('/api/bookings/review', 'POST', {
        petId: 'pet_a_booked',
        serviceType: 'DAYCARE',
        daycareMode: 'single',
        daycareStartDate: futureDate,
      })
    );
    assert.strictEqual(revRes.status, 200);
    const revJson = await revRes.json();
    assert.strictEqual(revJson.success, true);

    const bkRes = await bookingsApi.POST(
      makeRequest('/api/bookings', 'POST', {
        idempotencyKey: 'idem_no_phone_allowed',
        petId: 'pet_a_booked',
        serviceType: 'DAYCARE',
        daycareMode: 'single',
        daycareStartDate: futureDate,
      })
    );
    assert.strictEqual(bkRes.status, 201);
    const bkJson = await bkRes.json();
    assert.strictEqual(bkJson.success, true);
  });

  await testCase('2.3 Profile GET/PATCH updates name, allows optional empty phone, validates Nigerian phone, rejects protected fields, and isolates customers', async () => {
    activeCookieToken = tokens.cust_a;
    const getRes = await profileApi.GET();
    assert.strictEqual(getRes.status, 200);
    const getJson = await getRes.json();
    assert.strictEqual(getJson.profile.email, 'alice@example.com');
    assert.strictEqual(getJson.profile.phone, null);

    // Reject protected fields
    for (const attempt of [
      { name: 'Alice Updated', phone: '08031234567', email: 'hacker@example.com' },
      { name: 'Alice Updated', phone: '08031234567', role: 'MANAGER' },
      { name: 'Alice Updated', phone: '08031234567', customerId: '9999' },
      { name: 'Alice Updated', phone: '08031234567', isActive: false },
    ]) {
      const badRes = await profileApi.PATCH(makeRequest('/api/profile', 'PATCH', attempt));
      assert.strictEqual(badRes.status, 400);
    }

    // Reject single-char name & foreign/invalid phone
    assert.strictEqual((await profileApi.PATCH(makeRequest('/api/profile', 'PATCH', { name: 'A', phone: '08031234567' }))).status, 400);
    assert.strictEqual((await profileApi.PATCH(makeRequest('/api/profile', 'PATCH', { name: 'Alice', phone: '+14155551234' }))).status, 400);
    assert.strictEqual((await profileApi.PATCH(makeRequest('/api/profile', 'PATCH', { name: 'Alice', phone: '080123' }))).status, 400);

    // Empty / blank phone is allowed and saves phone as null
    const emptyPhoneRes = await profileApi.PATCH(
      makeRequest('/api/profile', 'PATCH', { name: 'Alice', phone: '' })
    );
    assert.strictEqual(emptyPhoneRes.status, 200);
    assert.strictEqual((await emptyPhoneRes.json()).profile.phone, null);

    // Valid single-word name (2-100 chars) + Nigerian local phone normalizes to +234
    const okRes = await profileApi.PATCH(
      makeRequest('/api/profile', 'PATCH', { name: 'Alice', phone: '0803 123 4567' })
    );
    assert.strictEqual(okRes.status, 200);
    const okJson = await okRes.json();
    assert.strictEqual(okJson.profile.name, 'Alice');
    assert.strictEqual(okJson.profile.phone, '+2348031234567');
    assert.strictEqual(okJson.profile.email, 'alice@example.com');
    assert.strictEqual(okJson.profile.customerId, '1042');

    // Bob remains isolated
    activeCookieToken = tokens.cust_b;
    const bobRes = await (await profileApi.GET()).json();
    assert.strictEqual(bobRes.profile.email, 'bob@example.com');
    assert.strictEqual(bobRes.profile.phone, '+2348099998888');
  });

  // 3. Pets CRUD, weights, species lock, archive/unarchive, and snapshot preservation
  await testCase('3.1 Pet creation & weight validation (0.5-120 kg, 1 decimal) + ownership isolation', async () => {
    activeCookieToken = tokens.cust_a;

    // Invalid weights rejected
    for (const badWeight of [0.4, 120.1, 12.34, -2, 'abc']) {
      const badRes = await petsApi.POST(
        makeRequest('/api/pets', 'POST', { name: 'Max', species: 'DOG', weightKg: badWeight })
      );
      assert.strictEqual(badRes.status, 400, `Expected 400 for weightKg=${badWeight}`);
    }

    // Protected ownerId rejected
    const ownerRes = await petsApi.POST(
      makeRequest('/api/pets', 'POST', { name: 'Max', species: 'DOG', ownerId: 'cust_b' })
    );
    assert.strictEqual(ownerRes.status, 400);

    // Valid boundary weight 0.5 & 120.0
    const addSmall = await petsApi.POST(
      makeRequest('/api/pets', 'POST', { name: 'Tiny', species: 'DOG', weightKg: 0.5, breed: 'Chihuahua' })
    );
    assert.strictEqual(addSmall.status, 201);
    const smallJson = await addSmall.json();
    assert.strictEqual(smallJson.pet.sizeTier, 'SMALL');

    // Customer A cannot read, edit, archive, or unarchive Customer B's pet
    assert.strictEqual((await petByIdApi.GET(makeRequest('/api/pets/pet_b_secret'), { params: { id: 'pet_b_secret' } })).status, 404);
    assert.strictEqual((await petByIdApi.PATCH(makeRequest('/api/pets/pet_b_secret', 'PATCH', { name: 'Hacked' }), { params: { id: 'pet_b_secret' } })).status, 404);
    assert.strictEqual((await petArchiveApi.POST(makeRequest('/api/pets/pet_b_secret/archive', 'POST'), { params: { id: 'pet_b_secret' } })).status, 404);
    assert.strictEqual((await petUnarchiveApi.POST(makeRequest('/api/pets/pet_b_secret/unarchive', 'POST'), { params: { id: 'pet_b_secret' } })).status, 404);
    assert.strictEqual(db.pets.find((p) => p.id === 'pet_b_secret').name, 'Whiskers');
  });

  await testCase('3.2 Edit pet corrects missing dog weight & recalculates size tier while preserving optional fields', async () => {
    activeCookieToken = tokens.cust_a;

    // Simba starts as DOG with weightKg: null and breed: 'Golden Retriever'
    const patchRes = await petByIdApi.PATCH(
      makeRequest('/api/pets/pet_a_unbooked', 'PATCH', { weightKg: 26.4 }),
      { params: { id: 'pet_a_unbooked' } }
    );
    assert.strictEqual(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.strictEqual(patchJson.pet.weightKg, 26.4);
    assert.strictEqual(patchJson.pet.sizeTier, 'LARGE');
    assert.strictEqual(patchJson.pet.breed, 'Golden Retriever', 'Omitted optional breed preserved');
    assert.strictEqual(patchJson.pet.careNotes, 'Gentle brush please', 'Omitted careNotes preserved');

    // Unbooked pet can change species (e.g., to CAT), then back to DOG
    const changeToCat = await petByIdApi.PATCH(
      makeRequest('/api/pets/pet_a_unbooked', 'PATCH', { species: 'CAT' }),
      { params: { id: 'pet_a_unbooked' } }
    );
    assert.strictEqual(changeToCat.status, 200);
    assert.strictEqual((await changeToCat.json()).pet.species, 'CAT');

    await petByIdApi.PATCH(
      makeRequest('/api/pets/pet_a_unbooked', 'PATCH', { species: 'DOG', weightKg: 14.2 }),
      { params: { id: 'pet_a_unbooked' } }
    );
  });

  await testCase('3.3 Species cannot be changed after bookings exist, and historical snapshots remain intact after pet edits', async () => {
    activeCookieToken = tokens.cust_a;

    const speciesChangeRes = await petByIdApi.PATCH(
      makeRequest('/api/pets/pet_a_booked', 'PATCH', { species: 'DOG' }),
      { params: { id: 'pet_a_booked' } }
    );
    assert.strictEqual(speciesChangeRes.status, 400);
    assert.strictEqual((await speciesChangeRes.json()).code, 'SPECIES_LOCKED_AFTER_BOOKING');

    // Editing name & weight succeeds without changing bk_coco_hist snapshots
    const editCoco = await petByIdApi.PATCH(
      makeRequest('/api/pets/pet_a_booked', 'PATCH', { name: 'Coco Bean', weightKg: 4.9 }),
      { params: { id: 'pet_a_booked' } }
    );
    assert.strictEqual(editCoco.status, 200);

    const histBooking = db.bookings.find((b) => b.id === 'bk_coco_hist');
    assert.strictEqual(histBooking.petNameSnapshot, 'Coco');
    assert.strictEqual(histBooking.petSpeciesSnapshot, 'CAT');
    assert.strictEqual(Number(histBooking.petWeightKgSnapshot), 4.2);
  });

  await testCase('3.4 Archive & unarchive lifecycle: excludes archived from booking selection, preserves bookings, restores on unarchive', async () => {
    activeCookieToken = tokens.cust_a;

    // Archive Coco
    const archRes = await petArchiveApi.POST(
      makeRequest('/api/pets/pet_a_booked/archive', 'POST'),
      { params: { id: 'pet_a_booked' } }
    );
    assert.strictEqual(archRes.status, 200);
    assert.ok((await archRes.json()).pet.archivedAt !== null);

    // Default GET /api/pets excludes archived Coco
    const defaultPets = await (await petsApi.GET(makeRequest('/api/pets'))).json();
    assert.ok(!defaultPets.pets.some((p) => p.id === 'pet_a_booked'));

    // Dashboard ?includeArchived=true returns Coco
    const allPets = await (await petsApi.GET(makeRequest('/api/pets?includeArchived=true'))).json();
    const cocoEntry = allPets.pets.find((p) => p.id === 'pet_a_booked');
    assert.ok(cocoEntry && cocoEntry.archivedAt !== null);

    // Historical booking remains intact
    assert.ok(db.bookings.some((b) => b.id === 'bk_coco_hist'));

    // Archived pet cannot be booked (404)
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    const archivedRev = await bookingsReviewApi.POST(
      makeRequest('/api/bookings/review', 'POST', {
        petId: 'pet_a_booked',
        serviceType: 'DAYCARE',
        daycareMode: 'single',
        daycareStartDate: tomorrow,
      })
    );
    assert.strictEqual(archivedRev.status, 404);

    await assert.rejects(
      () =>
        capacityMod.createBookingWithCapacityHold({
          customerId: 'cust_a',
          idempotencyKey: 'idem_archived_pet',
          petId: 'pet_a_booked',
          serviceType: 'DAYCARE',
          daycareMode: 'single',
          daycareStartDate: tomorrow,
        }),
      (err) => err.statusCode === 404
    );

    // Unarchive Coco -> returns to default list & can pass booking review + booking hold
    const unarchRes = await petUnarchiveApi.POST(
      makeRequest('/api/pets/pet_a_booked/unarchive', 'POST'),
      { params: { id: 'pet_a_booked' } }
    );
    assert.strictEqual(unarchRes.status, 200);
    assert.strictEqual((await unarchRes.json()).pet.archivedAt, null);

    const restoredPets = await (await petsApi.GET(makeRequest('/api/pets'))).json();
    assert.ok(restoredPets.pets.some((p) => p.id === 'pet_a_booked'));

    const validRev = await bookingsReviewApi.POST(
      makeRequest('/api/bookings/review', 'POST', {
        petId: 'pet_a_booked',
        serviceType: 'DAYCARE',
        daycareMode: 'single',
        daycareStartDate: tomorrow,
      })
    );
    assert.strictEqual(validRev.status, 200);

    const validBk = await bookingsApi.POST(
      makeRequest('/api/bookings', 'POST', {
        idempotencyKey: 'idem_valid_with_phone',
        petId: 'pet_a_booked',
        serviceType: 'DAYCARE',
        daycareMode: 'single',
        daycareStartDate: tomorrow,
      })
    );
    assert.strictEqual(validBk.status, 201);
  });

  // 4. Same-origin & rate-limit protections
  await testCase('4.1 Same-origin check blocks cross-origin mutations with 403', async () => {
    activeCookieToken = tokens.cust_a;
    const csrfProfile = await profileApi.PATCH(
      makeRequest('/api/profile', 'PATCH', { name: 'Alice', phone: '08031234567' }, { origin: 'https://evil.example' })
    );
    assert.strictEqual(csrfProfile.status, 403);

    const csrfPet = await petsApi.POST(
      makeRequest('/api/pets', 'POST', { name: 'Rex', species: 'DOG' }, { 'sec-fetch-site': 'cross-site' })
    );
    assert.strictEqual(csrfPet.status, 403);
  });

  await testCase('4.2 Rate limits enforce 429 with Retry-After on profile and pet mutations', async () => {
    activeCookieToken = tokens.cust_b;
    db.rateLimits.clear();

    for (let i = 0; i < 20; i++) {
      const r = await profileApi.PATCH(
        makeRequest('/api/profile', 'PATCH', { name: 'Bob Bello', phone: '+2348099998888' }, { 'x-test-client-ip': '198.51.100.88' })
      );
      assert.strictEqual(r.status, 200);
    }
    const limitedProfile = await profileApi.PATCH(
      makeRequest('/api/profile', 'PATCH', { name: 'Bob Bello', phone: '+2348099998888' }, { 'x-test-client-ip': '198.51.100.88' })
    );
    assert.strictEqual(limitedProfile.status, 429);
    assert.ok(limitedProfile.headers.get('Retry-After'));

    for (let i = 0; i < 30; i++) {
      const r = await petsApi.POST(
        makeRequest('/api/pets', 'POST', { name: `Pet${i}`, species: 'CAT' }, { 'x-test-client-ip': '198.51.100.89' })
      );
      assert.strictEqual(r.status, 201);
    }
    const limitedPet = await petsApi.POST(
      makeRequest('/api/pets', 'POST', { name: 'PetLimit', species: 'CAT' }, { 'x-test-client-ip': '198.51.100.89' })
    );
    assert.strictEqual(limitedPet.status, 429);
    assert.ok(limitedPet.headers.get('Retry-After'));
  });

  // 5. Dashboard SSR & booking UI integration checks
  await testCase('5.1 Dashboard profile/pets SSR guards, open-redirect prevention, and navigation links', async () => {
    activeCookieToken = undefined;
    await assert.rejects(
      () => dashboardProfilePage.default({ searchParams: {} }),
      (err) => err instanceof RedirectSignal && err.url === '/auth?mode=login&returnUrl=%2Fdashboard%2Fprofile'
    );
    await assert.rejects(
      () => dashboardPetsPage.default({ searchParams: {} }),
      (err) => err instanceof RedirectSignal && err.url === '/auth?mode=login&returnUrl=%2Fdashboard%2Fpets'
    );

    activeCookieToken = tokens.staff_mgr;
    assert.strictEqual(await dashboardProfilePage.default({ searchParams: {} }), null);
    assert.strictEqual(await dashboardPetsPage.default({ searchParams: {} }), null);

    // Safe internal returnUrl preserved; external URL neutralized
    activeCookieToken = tokens.cust_a;
    const profileElSafe = await dashboardProfilePage.default({ searchParams: { returnUrl: '/book' } });
    const profileHtmlSafe = ReactDOMServer.renderToString(profileElSafe);
    assert.ok(profileHtmlSafe.includes('href="/book"'));

    const profileElEvil = await dashboardProfilePage.default({ searchParams: { returnUrl: 'https://evil.example' } });
    const profileHtmlEvil = ReactDOMServer.renderToString(profileElEvil);
    assert.ok(!profileHtmlEvil.includes('evil.example'));

    const petsEl = await dashboardPetsPage.default({ searchParams: { edit: 'pet_a_unbooked', returnUrl: '/book' } });
    const petsHtml = ReactDOMServer.renderToString(petsEl);
    assert.ok(petsHtml.includes('My Pets'));
    assert.ok(petsHtml.includes('DHPP'));
    assert.ok(petsHtml.includes('FVRCP'));
    assert.ok(petsHtml.includes('href="/book"'));

    const shellEl = React.createElement(
      dashboardShell.default,
      { customer: { id: 'cust_a', customerId: '1042', name: 'Alice', email: 'alice@example.com' } },
      React.createElement('div', null, 'content')
    );
    const shellHtml = ReactDOMServer.renderToString(shellEl);
    assert.ok(shellHtml.includes('href="/dashboard/profile"'));
    assert.ok(shellHtml.includes('href="/dashboard/pets"'));
    assert.ok(shellHtml.includes('My Bookings') && shellHtml.includes('Coming soon'));
    assert.ok(shellHtml.includes('Support'));
    assert.ok(shellHtml.includes('Account &amp; Security'));

    const overviewHtml = ReactDOMServer.renderToString(await dashboardPage.default());
    assert.ok(overviewHtml.includes('href="/dashboard/profile"'));
    assert.ok(overviewHtml.includes('href="/dashboard/pets"'));

    const bookSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/book/page.tsx'), 'utf8');
    assert.ok(!bookSrc.includes('/dashboard/profile?returnUrl=%2Fbook'));
    assert.ok(!bookSrc.includes('Nigerian Phone Number Required Before Booking'));
    assert.ok(bookSrc.includes('/dashboard/pets?edit='));
    assert.ok(!bookSrc.includes('function getDogSizeTier'));
    assert.ok(bookSrc.includes('calculateDogSizeTier('));
    assert.ok(bookSrc.includes('MIN_PET_WEIGHT_KG'));
  });

  console.log(`\n--- Phase 3 Verification Summary: ${passed} passed, ${failed} failed ---`);
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Phase 3 test suite crashed:', err);
  process.exit(1);
});
