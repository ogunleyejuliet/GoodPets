/**
 * Good Pets — Phase 4 Verification Suite: My Bookings, Booking Details & Payment History
 *
 * Self-contained offline verification using in-memory Prisma & Next.js mocks
 * (never connects to or mutates the live PostgreSQL database).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

process.env.AUTH_SECRET = 'phase4-test-secret-key-at-least-32-chars-long';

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
  usePathname: () => '/dashboard/bookings',
};

const nextImageMock = {
  __esModule: true,
  default: (props) =>
    React.createElement('img', { src: props.src, alt: props.alt, className: props.className }),
};

const nextLinkMock = {
  __esModule: true,
  default: (props) =>
    React.createElement('a', { href: props.href, className: props.className }, props.children),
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
  Prisma: { Decimal: DecimalMock },
  ServiceType: { GROOMING: 'GROOMING', DAYCARE: 'DAYCARE', BOARDING: 'BOARDING' },
  GroomingPackage: { BASIC: 'BASIC', FULL: 'FULL', PREMIUM: 'PREMIUM' },
  Species: { DOG: 'DOG', CAT: 'CAT' },
  BookingStatus: {
    PENDING_PAYMENT: 'PENDING_PAYMENT',
    CONFIRMED: 'CONFIRMED',
    NEEDS_ATTENTION: 'NEEDS_ATTENTION',
    EXPIRED: 'EXPIRED',
    COMPLETED: 'COMPLETED',
    NO_SHOW: 'NO_SHOW',
  },
  PaymentStatus: {
    INITIATED: 'INITIATED',
    SUCCEEDED: 'SUCCEEDED',
    FAILED: 'FAILED',
    ABANDONED: 'ABANDONED',
    DUPLICATE_SUCCESS: 'DUPLICATE_SUCCESS',
  },
};

function makeRequest(url, method = 'GET', body = undefined, headers = {}) {
  const defaultHeaders = {
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
    'x-test-client-ip': '198.51.100.15',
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
    json: async () => body,
  };
}

function getLagosTodayStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const lagosFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return lagosFmt.format(d);
}

function createFixtureStore() {
  const now = new Date();
  const todayStr = getLagosTodayStr(0);
  const yesterdayStr = getLagosTodayStr(-1);
  const tomorrowStr = getLagosTodayStr(1);
  const nextWeekStr = getLagosTodayStr(7);
  const twoWeeksStr = getLagosTodayStr(14);
  const lastMonthStr = getLagosTodayStr(-20);

  const users = [
    {
      id: 'cust_a',
      customerId: '1042',
      email: 'alice@example.com',
      emailVerified: now,
      name: 'Alice Adeyemi',
      phone: '+2348031234567',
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
      id: 'cust_empty',
      customerId: '3001',
      email: 'empty@example.com',
      emailVerified: now,
      name: 'New Customer',
      phone: null,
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
      name: 'Tola Desk',
      phone: null,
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
      phone: null,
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

  // Pet edited & archived after bookings were made — snapshots MUST NOT change!
  const pets = [
    {
      id: 'pet_simba',
      ownerId: 'cust_a',
      name: 'Simba (Edited Later)',
      species: 'DOG',
      breed: 'Golden Retriever',
      weightKg: new DecimalMock(30.5),
      careNotes: null,
      archivedAt: now, // Archived!
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pet_bob',
      ownerId: 'cust_b',
      name: 'Whiskers',
      species: 'CAT',
      breed: 'Persian',
      weightKg: new DecimalMock(5.0),
      careNotes: null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const bookings = [
    // 1. Upcoming CONFIRMED (nextWeekStr)
    {
      id: 'bk_a_conf_upcoming',
      reference: 'GP-A1CONF',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A1',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'GROOMING',
      groomingPackage: 'FULL',
      slotCode: '09:00',
      status: 'CONFIRMED',
      startDate: new Date(`${nextWeekStr}T00:00:00.000Z`),
      endDate: new Date(`${nextWeekStr}T00:00:00.000Z`),
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(27.0),
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 3500000,
      totalKobo: 3500000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: new Date(now.getTime() - 3600000),
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 7200000),
      updatedAt: now,
    },
    // 2. Upcoming PENDING_PAYMENT with active hold (tomorrowStr)
    {
      id: 'bk_a_pending_active',
      reference: 'GP-A2PEND',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A2',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'DAYCARE',
      groomingPackage: null,
      slotCode: null,
      status: 'PENDING_PAYMENT',
      startDate: new Date(`${tomorrowStr}T00:00:00.000Z`),
      endDate: new Date(`${tomorrowStr}T00:00:00.000Z`),
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(27.0),
      sizeTierSnapshot: null,
      unitPriceKobo: 1200000,
      totalKobo: 1200000,
      currency: 'NGN',
      holdExpiresAt: new Date(now.getTime() + 8 * 60000), // Active 8 mins left
      confirmedAt: null,
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 120000),
      updatedAt: now,
    },
    // 3. Upcoming NEEDS_ATTENTION (twoWeeksStr)
    {
      id: 'bk_a_attn',
      reference: 'GP-A3ATTN',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A3',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'BOARDING',
      groomingPackage: null,
      slotCode: null,
      status: 'NEEDS_ATTENTION',
      startDate: new Date(`${twoWeeksStr}T00:00:00.000Z`),
      endDate: new Date(`${getLagosTodayStr(16)}T00:00:00.000Z`),
      quantity: 2,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(27.0),
      sizeTierSnapshot: null,
      unitPriceKobo: 2500000,
      totalKobo: 5000000,
      currency: 'NGN',
      holdExpiresAt: new Date(now.getTime() - 3600000),
      confirmedAt: null,
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 4000000),
      updatedAt: now,
    },
    // 4. Past CONFIRMED (endDate === yesterdayStr < todayStr)
    {
      id: 'bk_a_conf_past',
      reference: 'GP-A4PAST',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A4',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'DAYCARE',
      groomingPackage: null,
      slotCode: null,
      status: 'CONFIRMED',
      startDate: new Date(`${yesterdayStr}T00:00:00.000Z`),
      endDate: new Date(`${yesterdayStr}T00:00:00.000Z`),
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(26.0),
      sizeTierSnapshot: null,
      unitPriceKobo: 1200000,
      totalKobo: 1200000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: new Date(now.getTime() - 2 * 86400000),
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 2 * 86400000),
      updatedAt: now,
    },
    // 5. Past COMPLETED
    {
      id: 'bk_a_completed',
      reference: 'GP-A5COMP',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A5',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'GROOMING',
      groomingPackage: 'BASIC',
      slotCode: '12:00',
      status: 'COMPLETED',
      startDate: new Date(`${lastMonthStr}T00:00:00.000Z`),
      endDate: new Date(`${lastMonthStr}T00:00:00.000Z`),
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(25.5),
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 2000000,
      totalKobo: 2000000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: new Date(now.getTime() - 22 * 86400000),
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 22 * 86400000),
      updatedAt: now,
    },
    // 6. Past EXPIRED
    {
      id: 'bk_a_expired',
      reference: 'GP-A6EXPR',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A6',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'DAYCARE',
      groomingPackage: null,
      slotCode: null,
      status: 'EXPIRED',
      startDate: new Date(`${tomorrowStr}T00:00:00.000Z`),
      endDate: new Date(`${tomorrowStr}T00:00:00.000Z`),
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(27.0),
      sizeTierSnapshot: null,
      unitPriceKobo: 1200000,
      totalKobo: 1200000,
      currency: 'NGN',
      holdExpiresAt: new Date(now.getTime() - 500000),
      confirmedAt: null,
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 900000),
      updatedAt: now,
    },
    // 7. Past NO_SHOW
    {
      id: 'bk_a_noshow',
      reference: 'GP-A7NSHW',
      idempotencyKey: 'SECRET_IDEMPOTENCY_A7',
      customerId: 'cust_a',
      petId: 'pet_simba',
      serviceType: 'GROOMING',
      groomingPackage: 'BASIC',
      slotCode: '15:00',
      status: 'NO_SHOW',
      startDate: new Date(`${getLagosTodayStr(-5)}T00:00:00.000Z`),
      endDate: new Date(`${getLagosTodayStr(-5)}T00:00:00.000Z`),
      quantity: 1,
      petNameSnapshot: 'Simba',
      petSpeciesSnapshot: 'DOG',
      petWeightKgSnapshot: new DecimalMock(26.0),
      sizeTierSnapshot: 'LARGE',
      unitPriceKobo: 2000000,
      totalKobo: 2000000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: new Date(now.getTime() - 7 * 86400000),
      rescheduleCount: 0,
      createdAt: new Date(now.getTime() - 7 * 86400000),
      updatedAt: now,
    },
    // 8. Customer B's secret booking
    {
      id: 'bk_b_secret',
      reference: 'GP-B9SECR',
      idempotencyKey: 'SECRET_IDEMPOTENCY_B9',
      customerId: 'cust_b',
      petId: 'pet_bob',
      serviceType: 'BOARDING',
      groomingPackage: null,
      slotCode: null,
      status: 'CONFIRMED',
      startDate: new Date(`${nextWeekStr}T00:00:00.000Z`),
      endDate: new Date(`${twoWeeksStr}T00:00:00.000Z`),
      quantity: 7,
      petNameSnapshot: 'Whiskers',
      petSpeciesSnapshot: 'CAT',
      petWeightKgSnapshot: new DecimalMock(5.0),
      sizeTierSnapshot: null,
      unitPriceKobo: 2500000,
      totalKobo: 17500000,
      currency: 'NGN',
      holdExpiresAt: null,
      confirmedAt: now,
      rescheduleCount: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];

  // Payments covering ALL 5 PaymentStatus values + multiple attempts on bk_a_conf_upcoming
  const payments = [
    {
      id: 'pay_1_abandoned',
      bookingId: 'bk_a_conf_upcoming',
      reference: 'PAY-GP-A1CONF-0001ABND',
      amountKobo: 3500000,
      currency: 'NGN',
      status: 'ABANDONED',
      channel: 'card',
      paystackTransactionId: null,
      accessCode: 'SECRET_ACCESS_CODE_1',
      gatewayResponse: 'Abandoned for new payment attempt',
      verifySummary: { secretGatewayDump: 'MUST_NOT_LEAK_1' },
      initiatedAt: new Date(now.getTime() - 7000000),
      paidAt: null,
      verifiedAt: null,
    },
    {
      id: 'pay_2_failed',
      bookingId: 'bk_a_conf_upcoming',
      reference: 'PAY-GP-A1CONF-0002FAIL',
      amountKobo: 3500000,
      currency: 'NGN',
      status: 'FAILED',
      channel: 'card',
      paystackTransactionId: '990011',
      accessCode: 'SECRET_ACCESS_CODE_2',
      gatewayResponse: 'Insufficient funds',
      verifySummary: { secretGatewayDump: 'MUST_NOT_LEAK_2' },
      initiatedAt: new Date(now.getTime() - 6000000),
      paidAt: null,
      verifiedAt: null,
    },
    {
      id: 'pay_3_succeeded',
      bookingId: 'bk_a_conf_upcoming',
      reference: 'PAY-GP-A1CONF-0003SUCC',
      amountKobo: 3500000,
      currency: 'NGN',
      status: 'SUCCEEDED',
      channel: 'card',
      paystackTransactionId: '990022',
      accessCode: 'SECRET_ACCESS_CODE_3',
      gatewayResponse: 'Approved',
      verifySummary: { secretGatewayDump: 'MUST_NOT_LEAK_3' },
      initiatedAt: new Date(now.getTime() - 5000000),
      paidAt: new Date(now.getTime() - 4950000),
      verifiedAt: new Date(now.getTime() - 4940000),
    },
    {
      id: 'pay_4_dup',
      bookingId: 'bk_a_conf_upcoming',
      reference: 'PAY-GP-A1CONF-0004DUPL',
      amountKobo: 3500000,
      currency: 'NGN',
      status: 'DUPLICATE_SUCCESS',
      channel: 'bank_transfer',
      paystackTransactionId: '990033',
      accessCode: 'SECRET_ACCESS_CODE_4',
      gatewayResponse: 'Approved',
      verifySummary: { secretGatewayDump: 'MUST_NOT_LEAK_4' },
      initiatedAt: new Date(now.getTime() - 4500000),
      paidAt: new Date(now.getTime() - 4400000),
      verifiedAt: new Date(now.getTime() - 4390000),
    },
    {
      id: 'pay_5_initiated',
      bookingId: 'bk_a_pending_active',
      reference: 'PAY-GP-A2PEND-0005INIT',
      amountKobo: 1200000,
      currency: 'NGN',
      status: 'INITIATED',
      channel: 'bank_transfer',
      paystackTransactionId: null,
      accessCode: 'SECRET_ACCESS_CODE_5',
      gatewayResponse: null,
      verifySummary: null,
      initiatedAt: new Date(now.getTime() - 100000),
      paidAt: null,
      verifiedAt: null,
    },
    {
      id: 'pay_b_secret',
      bookingId: 'bk_b_secret',
      reference: 'PAY-GP-B9SECR-9999SECR',
      amountKobo: 17500000,
      currency: 'NGN',
      status: 'SUCCEEDED',
      channel: 'card',
      paystackTransactionId: '999999',
      accessCode: 'SECRET_ACCESS_CODE_B',
      gatewayResponse: 'Approved',
      verifySummary: { secretGatewayDump: 'MUST_NOT_LEAK_BOB' },
      initiatedAt: now,
      paidAt: now,
      verifiedAt: now,
    },
  ];

  function pick(obj, select) {
    if (!select) return { ...obj };
    const out = {};
    for (const key of Object.keys(select)) {
      if (select[key]) {
        out[key] = obj[key];
      }
    }
    return out;
  }

  function hydrateBooking(b, select) {
    const out = pick(b, select);
    if (select?.payments) {
      const bookingPayments = payments
        .filter((p) => p.bookingId === b.id)
        .sort((a, z) => z.initiatedAt.getTime() - a.initiatedAt.getTime())
        .map((p) => pick(p, select.payments.select));
      out.payments = bookingPayments;
    }
    return out;
  }

  let paystackVerifyCalled = 0;
  let paystackInitCalls = 0;

  const db = {
    users,
    bookings,
    payments,
    getPaystackVerifyCalled: () => paystackVerifyCalled,
    getPaystackInitCalls: () => paystackInitCalls,
    incPaystackVerifyCalled: () => ++paystackVerifyCalled,
    incPaystackInitCalls: () => ++paystackInitCalls,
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
    },
    pet: {
      findMany: async ({ where }) =>
        pets.filter((p) => {
          if (where.ownerId && p.ownerId !== where.ownerId) return false;
          if ('archivedAt' in where && where.archivedAt === null && p.archivedAt !== null) return false;
          return true;
        }),
    },
    booking: {
      findMany: async ({ where, select }) => {
        return bookings
          .filter((b) => {
            if (where?.customerId && b.customerId !== where.customerId) return false;
            return true;
          })
          .map((b) => hydrateBooking(b, select));
      },
      findFirst: async ({ where, select }) => {
        const match = bookings.find((b) => {
          if (where?.customerId && b.customerId !== where.customerId) return false;
          if (where?.OR) {
            const orMatched = where.OR.some((cond) => {
              if (cond.id && b.id === cond.id) return true;
              if (cond.reference && b.reference === cond.reference) return true;
              return false;
            });
            if (!orMatched) return false;
          }
          return true;
        });
        return match ? hydrateBooking(match, select) : null;
      },
      findUnique: async ({ where, include }) => {
        const match = bookings.find((b) => (where.reference ? b.reference === where.reference : b.id === where.id));
        if (!match) return null;
        const out = { ...match };
        if (include?.payments) {
          out.payments = payments
            .filter((p) => p.bookingId === match.id)
            .sort((a, z) => z.initiatedAt.getTime() - a.initiatedAt.getTime());
        }
        return out;
      },
    },
    payment: {
      count: async ({ where }) => {
        return payments.filter((p) => {
          const bk = bookings.find((b) => b.id === p.bookingId);
          if (where?.booking?.customerId && bk?.customerId !== where.booking.customerId) return false;
          if (where?.status && p.status !== where.status) return false;
          return true;
        }).length;
      },
      findMany: async ({ where, skip = 0, take = 20, select }) => {
        const list = payments
          .filter((p) => {
            const bk = bookings.find((b) => b.id === p.bookingId);
            if (where?.booking?.customerId && bk?.customerId !== where.booking.customerId) return false;
            if (where?.status && p.status !== where.status) return false;
            return true;
          })
          .sort((a, z) => {
            const diff = z.initiatedAt.getTime() - a.initiatedAt.getTime();
            return diff !== 0 ? diff : z.id.localeCompare(a.id);
          })
          .slice(skip, skip + take)
          .map((p) => {
            const out = pick(p, select);
            if (select?.booking) {
              const bk = bookings.find((b) => b.id === p.bookingId);
              out.booking = bk ? pick(bk, select.booking.select) : null;
            }
            return out;
          });
        return list;
      },
      update: async ({ where, data }) => {
        const idx = payments.findIndex((p) => p.id === where.id);
        if (idx === -1) throw new Error('Payment not found');
        payments[idx] = { ...payments[idx], ...data };
        return payments[idx];
      },
      create: async ({ data }) => {
        const row = { id: `pay_new_${payments.length + 1}`, ...data };
        payments.push(row);
        return row;
      },
    },
  };

  return db;
}

async function runSuite() {
  console.log('--- Phase 4 Verification Suite: My Bookings, Booking Details & Payment History ---');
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

  const paystackMock = {
    __esModule: true,
    initializePaystackTransaction: async ({ reference }) => {
      db.incPaystackInitCalls();
      return {
        authorization_url: `https://checkout.paystack.com/test/${reference}`,
        access_code: `ACC_${reference}`,
        reference,
      };
    },
    verifyPaystackTransaction: async (reference) => {
      db.incPaystackVerifyCalled();
      return { data: { status: 'abandoned', reference } };
    },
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
    'src/lib/paystack': paystackMock,
    'src/lib/capacity': { releaseExpiredHolds: async () => 0 },
  };

  const bookingsListApi = loadTsModule('src/app/api/dashboard/bookings/route.ts', sharedMocks);
  const bookingDetailApi = loadTsModule('src/app/api/dashboard/bookings/[id]/route.ts', sharedMocks);
  const paymentsHistoryApi = loadTsModule('src/app/api/dashboard/payments/route.ts', sharedMocks);
  const paymentsInitApi = loadTsModule('src/app/api/payments/initialize/route.ts', sharedMocks);
  const bookingsPage = loadTsModule('src/app/dashboard/bookings/page.tsx', sharedMocks);
  const bookingDetailPage = loadTsModule('src/app/dashboard/bookings/[id]/page.tsx', sharedMocks);
  const dashboardPage = loadTsModule('src/app/dashboard/page.tsx', sharedMocks);
  const dashboardShell = loadTsModule('src/app/dashboard/DashboardShell.tsx', sharedMocks);

  const tokens = {};
  for (const u of db.users) {
    const s = await authMod.createUserSession({
      id: u.id,
      role: u.role,
      sessionVersion: u.sessionVersion,
    });
    tokens[u.id] = s.rawToken;
  }

  // 1. Authorization & Ownership Isolation
  await testCase('1.1 Unauthenticated requests return 401 and staff roles return 403 across booking & payment APIs', async () => {
    activeCookieToken = undefined;
    assert.strictEqual((await bookingsListApi.GET(makeRequest('/api/dashboard/bookings'))).status, 401);
    assert.strictEqual((await bookingDetailApi.GET(makeRequest('/api/dashboard/bookings/GP-A1CONF'), { params: { id: 'GP-A1CONF' } })).status, 401);
    assert.strictEqual((await paymentsHistoryApi.GET(makeRequest('/api/dashboard/payments'))).status, 401);

    for (const staffId of ['staff_fd', 'staff_mgr']) {
      activeCookieToken = tokens[staffId];
      assert.strictEqual((await bookingsListApi.GET(makeRequest('/api/dashboard/bookings'))).status, 403);
      assert.strictEqual((await bookingDetailApi.GET(makeRequest('/api/dashboard/bookings/GP-A1CONF'), { params: { id: 'GP-A1CONF' } })).status, 403);
      assert.strictEqual((await paymentsHistoryApi.GET(makeRequest('/api/dashboard/payments'))).status, 403);
      assert.strictEqual(await bookingsPage.default({ searchParams: {} }), null);
      assert.strictEqual(await bookingDetailPage.default({ params: { id: 'GP-A1CONF' } }), null);
    }
  });

  await testCase('1.2 Customer A cannot access Customer B bookings (by ID or reference) or payments (404 / isolated)', async () => {
    activeCookieToken = tokens.cust_a;

    const listJson = await (await bookingsListApi.GET(makeRequest('/api/dashboard/bookings'))).json();
    assert.ok(!JSON.stringify(listJson).includes('GP-B9SECR'));
    assert.ok(!JSON.stringify(listJson).includes('Whiskers'));

    const payJson = await (await paymentsHistoryApi.GET(makeRequest('/api/dashboard/payments'))).json();
    assert.ok(!JSON.stringify(payJson).includes('PAY-GP-B9SECR'));
    assert.ok(!JSON.stringify(payJson).includes('GP-B9SECR'));

    // Accessing Customer B booking by internal ID AND public reference returns 404
    assert.strictEqual(
      (await bookingDetailApi.GET(makeRequest('/api/dashboard/bookings/bk_b_secret'), { params: { id: 'bk_b_secret' } })).status,
      404
    );
    assert.strictEqual(
      (await bookingDetailApi.GET(makeRequest('/api/dashboard/bookings/GP-B9SECR'), { params: { id: 'GP-B9SECR' } })).status,
      404
    );

    const detail404Html = ReactDOMServer.renderToString(
      await bookingDetailPage.default({ params: { id: 'GP-B9SECR' } })
    );
    assert.ok(detail404Html.includes('Booking Not Found'));
    assert.ok(!detail404Html.includes('Whiskers'));
  });

  // 2. Booking Lists, Africa/Lagos Date Partitioning, Sorting, Filtering, Pagination, Empty State
  await testCase('2.1 Booking list partitions upcoming vs past using Africa/Lagos dates, sorts accurately, filters, and paginates', async () => {
    activeCookieToken = tokens.cust_a;

    // All bookings (7 for Customer A)
    const allRes = await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?scope=all'));
    assert.strictEqual(allRes.status, 200);
    const allJson = await allRes.json();
    assert.strictEqual(allJson.totalAllCount, 7);
    assert.strictEqual(allJson.upcomingCount, 3); // GP-A2PEND (+1d), GP-A1CONF (+7d), GP-A3ATTN (+14d)
    assert.strictEqual(allJson.pastCount, 4);     // GP-A4PAST (-1d CONFIRMED), GP-A7NSHW (-5d), GP-A5COMP (-20d), GP-A6EXPR

    // Upcoming sorted ascending by startDate
    const upRes = await (await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?scope=upcoming'))).json();
    assert.deepStrictEqual(
      upRes.bookings.map((b) => b.reference),
      ['GP-A2PEND', 'GP-A1CONF', 'GP-A3ATTN']
    );

    // Past sorted descending by startDate
    const pastRes = await (await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?scope=past'))).json();
    assert.strictEqual(pastRes.bookings.length, 4);
    assert.strictEqual(pastRes.bookings[0].reference, 'GP-A6EXPR'); // tomorrow's expired booking is EXPIRED -> Past!
    assert.strictEqual(pastRes.bookings[1].reference, 'GP-A4PAST'); // yesterday's CONFIRMED -> Past!
    assert.strictEqual(pastRes.bookings[2].reference, 'GP-A7NSHW');
    assert.strictEqual(pastRes.bookings[3].reference, 'GP-A5COMP');

    // Status filter
    const expiredOnly = await (await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?status=EXPIRED'))).json();
    assert.strictEqual(expiredOnly.bookings.length, 1);
    assert.strictEqual(expiredOnly.bookings[0].reference, 'GP-A6EXPR');

    // Pagination (limit=2, page=2)
    const page2 = await (await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?scope=all&limit=2&page=2'))).json();
    assert.strictEqual(page2.bookings.length, 2);
    assert.strictEqual(page2.pagination.page, 2);
    assert.strictEqual(page2.pagination.totalPages, 4);

    // Reject invalid filter / limit > 50
    assert.strictEqual((await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?limit=51'))).status, 400);
    assert.strictEqual((await bookingsListApi.GET(makeRequest('/api/dashboard/bookings?scope=invalid'))).status, 400);

    // Empty customer
    activeCookieToken = tokens.cust_empty;
    const emptyJson = await (await bookingsListApi.GET(makeRequest('/api/dashboard/bookings'))).json();
    assert.strictEqual(emptyJson.totalAllCount, 0);
    assert.strictEqual(emptyJson.bookings.length, 0);
  });

  // 3. Booking Detail: ID & Reference Lookup, Snapshots Preserved, Pricing Math, Zero Side Effects, No Sensitive Leaks
  await testCase('3.1 Booking detail supports ID & reference, preserves pet snapshots after edit/archive, hides secrets, and triggers no Paystack calls', async () => {
    activeCookieToken = tokens.cust_a;
    const verifyBefore = db.getPaystackVerifyCalled();
    const initBefore = db.getPaystackInitCalls();

    const byIdRes = await bookingDetailApi.GET(
      makeRequest('/api/dashboard/bookings/bk_a_conf_upcoming'),
      { params: { id: 'bk_a_conf_upcoming' } }
    );
    assert.strictEqual(byIdRes.status, 200);
    const byIdJson = await byIdRes.json();

    const byRefRes = await bookingDetailApi.GET(
      makeRequest('/api/dashboard/bookings/GP-A1CONF'),
      { params: { id: 'GP-A1CONF' } }
    );
    assert.strictEqual(byRefRes.status, 200);
    const byRefJson = await byRefRes.json();

    assert.strictEqual(byIdJson.booking.id, byRefJson.booking.id);
    // Snapshot preserved even though current pet_simba is named "Simba (Edited Later)", 30.5 kg, and archived!
    assert.strictEqual(byRefJson.booking.petNameSnapshot, 'Simba');
    assert.strictEqual(byRefJson.booking.petWeightKgSnapshot, 27);
    assert.strictEqual(byRefJson.booking.sizeTierSnapshot, 'LARGE');
    assert.strictEqual(byRefJson.booking.unitPriceKobo * byRefJson.booking.quantity, byRefJson.booking.totalKobo);
    assert.strictEqual(byRefJson.booking.formattedTotal, '₦35,000');

    // All 4 attempts returned newest first
    assert.strictEqual(byRefJson.booking.payments.length, 4);
    assert.strictEqual(byRefJson.booking.payments[0].status, 'DUPLICATE_SUCCESS');
    assert.strictEqual(byRefJson.booking.payments[1].status, 'SUCCEEDED');
    assert.strictEqual(byRefJson.booking.payments[2].status, 'FAILED');
    assert.strictEqual(byRefJson.booking.payments[3].status, 'ABANDONED');

    // Sensitive fields stripped
    const rawDetail = JSON.stringify(byRefJson);
    assert.ok(!rawDetail.includes('SECRET_IDEMPOTENCY'));
    assert.ok(!rawDetail.includes('SECRET_ACCESS_CODE'));
    assert.ok(!rawDetail.includes('MUST_NOT_LEAK'));

    // Zero Paystack calls triggered by GET
    assert.strictEqual(db.getPaystackVerifyCalled(), verifyBefore);
    assert.strictEqual(db.getPaystackInitCalls(), initBefore);
  });

  // 4. Payment History Accuracy
  await testCase('4.1 Payment history lists all 5 payment statuses chronologically with accurate associations and zero secret leaks', async () => {
    activeCookieToken = tokens.cust_a;
    const res = await paymentsHistoryApi.GET(makeRequest('/api/dashboard/payments'));
    assert.strictEqual(res.status, 200);
    const json = await res.json();

    assert.strictEqual(json.payments.length, 5);
    assert.deepStrictEqual(
      json.payments.map((p) => p.status),
      ['INITIATED', 'DUPLICATE_SUCCESS', 'SUCCEEDED', 'FAILED', 'ABANDONED']
    );
    assert.strictEqual(json.payments[0].bookingReference, 'GP-A2PEND');
    assert.strictEqual(json.payments[2].bookingReference, 'GP-A1CONF');
    assert.strictEqual(json.payments[2].statusDescription, 'Payment successful and verified.');
    assert.strictEqual(json.payments[4].statusDescription, 'Checkout attempt was not completed.');

    const rawPay = JSON.stringify(json);
    assert.ok(!rawPay.includes('SECRET_ACCESS_CODE'));
    assert.ok(!rawPay.includes('MUST_NOT_LEAK'));
    assert.ok(!rawPay.includes('SECRET_IDEMPOTENCY'));

    // Status filter on payment history
    const failedOnly = await (
      await paymentsHistoryApi.GET(makeRequest('/api/dashboard/payments?status=FAILED'))
    ).json();
    assert.strictEqual(failedOnly.payments.length, 1);
    assert.strictEqual(failedOnly.payments[0].reference, 'PAY-GP-A1CONF-0002FAIL');
  });

  // 5. Eligible Pending Payment Action vs Expired Hold
  await testCase('5.1 Eligible active PENDING_PAYMENT booking can pay via existing endpoint; expired booking cannot', async () => {
    activeCookieToken = tokens.cust_a;

    // Active hold SSR renders Pay / Retry Payment and zero Phase 5 placeholders
    const activeHtml = ReactDOMServer.renderToString(
      await bookingDetailPage.default({ params: { id: 'GP-A2PEND' } })
    );
    assert.ok(activeHtml.includes('Pay / Retry Payment'));
    assert.ok(!activeHtml.includes('Reschedule'));
    assert.ok(!activeHtml.includes('Pickup Authorization'));

    // Calling existing POST /api/payments/initialize succeeds for active PENDING_PAYMENT
    const initRes = await paymentsInitApi.POST(
      makeRequest('/api/payments/initialize', 'POST', {
        bookingReference: 'GP-A2PEND',
        channel: 'card',
      })
    );
    assert.strictEqual(initRes.status, 200);
    const initJson = await initRes.json();
    assert.strictEqual(initJson.success, true);
    assert.ok(initJson.authorizationUrl.includes('https://checkout.paystack.com/test/PAY-GP-A2PEND-'));

    // Expired booking SSR hides Pay / Retry Payment, and initialize rejects it
    const expiredHtml = ReactDOMServer.renderToString(
      await bookingDetailPage.default({ params: { id: 'GP-A6EXPR' } })
    );
    assert.ok(!expiredHtml.includes('Pay / Retry Payment'));

    const expiredInitRes = await paymentsInitApi.POST(
      makeRequest('/api/payments/initialize', 'POST', {
        bookingReference: 'GP-A6EXPR',
        channel: 'card',
      })
    );
    assert.strictEqual(expiredInitRes.status, 400);
  });

  // 6. Navigation, Overview Cards & ?tab=payments SSR
  await testCase('6.1 DashboardShell activates My Bookings, Overview links to booking details, and ?tab=payments opens Payment History', async () => {
    const shellEl = React.createElement(
      dashboardShell.default,
      { customer: { id: 'cust_a', customerId: '1042', name: 'Alice', email: 'alice@example.com' } },
      React.createElement('div', null, 'body')
    );
    const shellHtml = ReactDOMServer.renderToString(shellEl);
    assert.ok(shellHtml.includes('href="/dashboard/bookings"'));
    assert.ok(shellHtml.includes('Support') && shellHtml.includes('Coming soon'));
    assert.ok(shellHtml.includes('Account &amp; Security'));

    activeCookieToken = tokens.cust_a;
    const overviewHtml = ReactDOMServer.renderToString(await dashboardPage.default());
    assert.ok(overviewHtml.includes('href="/dashboard/bookings"'));
    assert.ok(overviewHtml.includes('href="/dashboard/bookings/GP-A1CONF"'));
    assert.ok(overviewHtml.includes('href="/dashboard/bookings/GP-A2PEND"'));
    assert.ok(overviewHtml.includes('href="/dashboard/bookings/GP-A3ATTN"'));

    const allBookingsHtml = ReactDOMServer.renderToString(
      await bookingsPage.default({ searchParams: { status: 'BOGUS_STATUS' } })
    );
    assert.ok(allBookingsHtml.includes('GP-A1CONF'));
    assert.ok(allBookingsHtml.includes('GP-A2PEND'));
    assert.ok(allBookingsHtml.includes('GP-A3ATTN'));
    assert.ok(!allBookingsHtml.includes('GP-B9SECR'));
    assert.ok(!allBookingsHtml.includes('Unable to load bookings'));

    const paymentsTabHtml = ReactDOMServer.renderToString(
      await bookingsPage.default({ searchParams: { tab: 'payments' } })
    );
    assert.ok(paymentsTabHtml.includes('Payment History'));
    assert.match(paymentsTabHtml, /aria-selected="true"[^>]*>Payment History/);
    assert.ok(paymentsTabHtml.includes('PAY-GP-A1CONF-0003SUCC'));
    assert.ok(!paymentsTabHtml.includes('PAY-GP-B9SECR'));
  });

  console.log(`\n--- Phase 4 Verification Summary: ${passed} passed, ${failed} failed ---`);
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Phase 4 test suite crashed:', err);
  process.exit(1);
});
