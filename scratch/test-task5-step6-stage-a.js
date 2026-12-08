/**
 * GoodPets Task 5 Step 6 — Stage A Automated Test Suite
 * Tests authentication, verification, booking, payment, late webhook, and email suppression safeguards.
 */
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets Task 5 Step 6 — Stage A Safeguards Test Suite ===\n');

const ROOT = path.resolve(__dirname, '..');
process.env.AUTH_SECRET = 'goodpets-stage-a-test-auth-secret-minimum-32-chars!';
process.env.VERIFICATION_CODE_SECRET = 'goodpets-stage-a-verif-secret-minimum-32-chars!';
process.env.EMAIL_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';

function loadTsModule(relPath, customMocks = {}) {
  const fullPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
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
      const candidates = [
        path.resolve(ROOT, mappedRel + '.ts'),
        path.resolve(ROOT, mappedRel + '.tsx'),
        path.resolve(ROOT, mappedRel, 'index.ts'),
      ];
      for (const candidate of candidates) {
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
      this.headers = new Map(Object.entries(init.headers || {}));
      this.cookies = { _cookies: new Map(), set: () => {} };
    }
    async json() {
      return JSON.parse(this._body);
    }
    static json(body, init = {}) {
      return new MockNextResponse(JSON.stringify(body), init);
    }
  }
  return { NextResponse: MockNextResponse, NextRequest: class {} };
}

function createJsonReq(body) {
  return {
    headers: { get: () => null },
    async json() {
      return body;
    },
  };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}:`, err);
    failed++;
  }
}

async function run() {
  // 1. Auth helper & token safeguards
  await test('1. consumeVerificationCode & consumeVerificationToken block locked/pending-deletion/anonymized users', async () => {
    const users = new Map();
    const authTokens = new Map();
    const emailOutbox = new Map();

    const makeTx = () => ({
      user: {
        findUnique: async ({ where }) => {
          if (where.id) return users.get(where.id) || null;
          if (where.email) {
            for (const u of users.values()) if (u.email === where.email) return u;
          }
          return null;
        },
        update: async ({ where, data }) => {
          const u = users.get(where.id);
          Object.assign(u, data);
          return u;
        },
      },
      authToken: {
        findUnique: async ({ where, include }) => {
          for (const t of authTokens.values()) {
            if ((where.tokenHash && t.tokenHash === where.tokenHash) || (where.id && t.id === where.id)) {
              return include?.user ? { ...t, user: users.get(t.userId) || null } : t;
            }
          }
          return null;
        },
        findFirst: async ({ where }) => {
          for (const t of authTokens.values()) {
            if (where.userId && t.userId !== where.userId) continue;
            if (where.tokenHash && t.tokenHash !== where.tokenHash) continue;
            return t;
          }
          return null;
        },
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => ({ count: 0 }),
        create: async ({ data }) => {
          const rec = { id: 'tok-' + crypto.randomUUID(), ...data };
          authTokens.set(rec.id, rec);
          return rec;
        },
        upsert: async ({ create }) => {
          const rec = { id: 'tok-' + crypto.randomUUID(), ...create };
          authTokens.set(rec.id, rec);
          return rec;
        },
      },
      emailOutbox: {
        findFirst: async () => null,
        create: async ({ data }) => {
          const rec = { id: 'obx-' + crypto.randomUUID(), ...data };
          emailOutbox.set(rec.id, rec);
          return rec;
        },
      },
    });

    const mockPrisma = { ...makeTx(), $transaction: async (fn) => fn(makeTx()) };
    const authModule = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrisma,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const outboxModule = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
    });
    const tokensModule = loadTsModule('src/lib/tokens.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
      '@/lib/outbox': outboxModule,
    });

    const pendingUser = {
      id: 'usr-pending-verif',
      email: 'pending@example.com',
      name: 'Pending User',
      customerId: '1001',
      role: 'CUSTOMER',
      isActive: false,
      deletionRequestedAt: new Date(),
      anonymizedAt: null,
      emailVerified: null,
    };
    users.set(pendingUser.id, pendingUser);
    await tokensModule.createVerificationCodeRecord(pendingUser.id, '123456', mockPrisma);

    await assert.rejects(
      () => tokensModule.consumeVerificationCode('pending@example.com', '123456', mockPrisma),
      (err) => err instanceof tokensModule.TokenNotFoundError
    );
    assert.strictEqual(pendingUser.emailVerified, null, 'Locked user must NOT get emailVerified set');
    assert.strictEqual(emailOutbox.size, 0, 'Locked user must NOT receive welcome email outbox record');

    // Legacy 64-hex token path also blocked without consuming token
    const rawHex = crypto.randomBytes(32).toString('hex');
    const hexHash = crypto.createHash('sha256').update(rawHex).digest('hex');
    authTokens.set('tok-hex', {
      id: 'tok-hex',
      userId: pendingUser.id,
      purpose: 'EMAIL_VERIFICATION',
      tokenHash: hexHash,
      expiresAt: new Date(Date.now() + 60000),
      usedAt: null,
    });

    await assert.rejects(
      () => tokensModule.consumeVerificationToken(rawHex, mockPrisma),
      (err) => err instanceof tokensModule.TokenNotFoundError
    );
    assert.strictEqual(authTokens.get('tok-hex').usedAt, null, 'Locked user token must remain untouched');
  });

  // 2. Resend verification ignores pending deletion & anonymized accounts
  await test('2. POST /api/auth/resend-verification suppresses resend for deletionRequestedAt/anonymizedAt', async () => {
    const users = new Map();
    let tokenCreated = 0;
    let outboxCreated = 0;

    const u = {
      id: 'usr-del',
      email: 'del@example.com',
      name: 'Del User',
      role: 'CUSTOMER',
      isActive: true, // even if isActive hadn't flipped, deletionRequestedAt blocks
      emailVerified: null,
      deletionRequestedAt: new Date(),
      anonymizedAt: null,
    };
    users.set(u.id, u);

    const mockPrisma = {
      user: {
        findUnique: async ({ where }) => (where.email === u.email ? u : null),
      },
      $transaction: async (fn) => fn(mockPrisma),
    };

    const route = loadTsModule('src/app/api/auth/resend-verification/route.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': loadTsModule('src/lib/auth.ts', {
        '@/lib/prisma': mockPrisma,
        'next/headers': { cookies: () => ({ get: () => undefined }) },
      }),
      '@/lib/tokens': {
        generateRawVerificationCode: () => '123456',
        hashVerificationCode: () => 'dummy',
        createVerificationCodeRecord: async () => {
          tokenCreated++;
          return { id: 't1' };
        },
      },
      '@/lib/outbox': {
        createEmailOutboxRecord: async () => {
          outboxCreated++;
          return { id: 'o1' };
        },
      },
      '@/inngest/client': { inngest: { send: async () => {} } },
      '@/inngest/functions/send-verification-email': { processOutboxVerificationEmail: async () => ({ success: true }) },
      '@/lib/rate-limit': {
        getClientIp: () => '127.0.0.1',
        deriveRateLimitKey: (p, v) => `${p}:${v}`,
        reserveRateLimits: async () => [],
        RateLimitClientIpError: class extends Error {},
        RateLimitExceededError: class extends Error {},
        RateLimitConfigError: class extends Error {},
        RateLimitUnavailableError: class extends Error {},
      },
      'next/server': createNextServerStub(),
    });

    const res = await route.POST(createJsonReq({ email: 'del@example.com' }));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(tokenCreated, 0, 'Must not generate AuthToken for pending-deletion account');
    assert.strictEqual(outboxCreated, 0, 'Must not generate EmailOutbox for pending-deletion account');
  });

  // 3. Booking & payment init safeguards
  await test('3. createBookingWithCapacityHold and initializeBookingPayment block locked/pending-deletion accounts', async () => {
    const users = new Map([
      [
        'cust_locked',
        {
          id: 'cust_locked',
          email: 'locked@example.com',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date(),
          anonymizedAt: null,
        },
      ],
    ]);

    const bookings = [
      {
        id: 'bk_locked',
        reference: 'GP-LOCKED',
        customerId: 'cust_locked',
        status: 'PENDING_PAYMENT',
        totalKobo: 2000000,
        holdExpiresAt: new Date(Date.now() + 600000),
        payments: [],
      },
    ];

    let paystackInitCalled = false;
    const mockPrisma = {
      user: {
        findUnique: async ({ where }) => users.get(where.id) || null,
        findFirst: async ({ where }) => users.get(where.id) || null,
      },
      booking: {
        findUnique: async ({ where }) =>
          bookings.find((b) => b.reference === where.reference || b.id === where.id) || null,
      },
      pet: { findFirst: async () => null },
    };

    const authModule = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrisma,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const capacityModule = loadTsModule('src/lib/capacity.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
      '@/lib/pricing': {},
      '@/lib/pricing-server': {},
      '@/lib/dates': {},
    });
    const paymentsModule = loadTsModule('src/lib/payments.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
      '@/lib/capacity': capacityModule,
      '@/lib/paystack': {
        initializePaystackTransaction: async () => {
          paystackInitCalled = true;
          return { authorization_url: 'https://x', access_code: 'ac' };
        },
        verifyPaystackTransaction: async () => ({ data: {} }),
      },
    });

    await assert.rejects(
      () =>
        capacityModule.createBookingWithCapacityHold({
          customerId: 'cust_locked',
          idempotencyKey: 'idem-1',
          petId: 'pet-1',
          serviceType: 'DAYCARE',
        }),
      (err) => err.statusCode === 403 && err.code === 'ACCOUNT_LOCKED'
    );

    await assert.rejects(
      () =>
        paymentsModule.initializeBookingPayment({
          bookingReference: 'GP-LOCKED',
          user: { id: 'cust_locked', email: 'locked@example.com' },
        }),
      (err) => err.statusCode === 403 && err.code === 'ACCOUNT_LOCKED'
    );
    assert.strictEqual(paystackInitCalled, false, 'Paystack initialize must never be called for locked user');
  });

  // 4. Late Paystack webhooks & duplicate webhooks on locked accounts
  await test('4. confirmBookingPayment reconciles late EXPIRED payment on locked account to NEEDS_ATTENTION and handles duplicate webhooks', async () => {
    const capUnit = { id: 'cu-1', capacity: 2, reserved: 0 };
    const users = new Map([
      [
        'cust_del',
        { id: 'cust_del', isActive: false, deletionRequestedAt: new Date(), anonymizedAt: null },
      ],
    ]);
    const booking = {
      id: 'bk-1',
      reference: 'GP-LATE1',
      customerId: 'cust_del',
      status: 'EXPIRED',
      totalKobo: 1200000,
      units: [{ id: 'bu-1', capacityUnitId: 'cu-1', releasedAt: new Date(), capacityUnit: capUnit }],
    };
    const payments = [
      { id: 'pay-1', reference: 'PAY-GP-LATE1-AAAA', bookingId: 'bk-1', status: 'INITIATED' },
      { id: 'pay-2', reference: 'PAY-GP-LATE1-BBBB', bookingId: 'bk-1', status: 'INITIATED' },
    ];

    const txClient = {
      user: { findUnique: async ({ where }) => users.get(where.id) || null },
      booking: {
        findUnique: async () => ({ ...booking }),
        update: async ({ data }) => {
          Object.assign(booking, data);
          return { ...booking };
        },
      },
      payment: {
        findFirst: async ({ where }) =>
          payments.find((p) => p.bookingId === where.bookingId && p.status === where.status) || null,
        update: async ({ where, data }) => {
          const p = payments.find((item) => item.id === where.id);
          Object.assign(p, data);
          return { ...p };
        },
      },
      capacityUnit: {
        findUnique: async () => ({ ...capUnit }),
        update: async ({ data }) => {
          capUnit.reserved += data.reserved.increment;
          return { ...capUnit };
        },
      },
      bookingUnit: { update: async () => ({}) },
    };

    const mockPrisma = {
      payment: {
        findUnique: async ({ where }) => {
          const p = payments.find((item) => item.reference === where.reference);
          return p ? { ...p, booking } : null;
        },
      },
      $transaction: async (fn) => fn(txClient),
    };

    const authModule = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrisma,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const paymentsModule = loadTsModule('src/lib/payments.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
      '@/lib/capacity': { releaseExpiredHolds: async () => 0 },
      '@/lib/paystack': {
        initializePaystackTransaction: async () => ({}),
        verifyPaystackTransaction: async () => ({ data: {} }),
      },
    });

    const lateRes = await paymentsModule.confirmBookingPayment('PAY-GP-LATE1-AAAA', {
      verifiedData: {
        id: 9001,
        status: 'success',
        currency: 'NGN',
        amount: 1200000,
        channel: 'bank_transfer',
        gateway_response: 'Approved',
      },
    });

    assert.strictEqual(lateRes.success, true);
    assert.strictEqual(lateRes.status, 'NEEDS_ATTENTION');
    assert.strictEqual(booking.status, 'NEEDS_ATTENTION');
    assert.strictEqual(payments[0].status, 'SUCCEEDED');
    assert.strictEqual(capUnit.reserved, 0, 'Must NOT re-allocate live capacity to locked/deleted account');

    // Second webhook for same NEEDS_ATTENTION booking records DUPLICATE_SUCCESS without throwing
    const dupRes = await paymentsModule.confirmBookingPayment('PAY-GP-LATE1-BBBB', {
      verifiedData: {
        id: 9002,
        status: 'success',
        currency: 'NGN',
        amount: 1200000,
        channel: 'card',
        gateway_response: 'Approved',
      },
    });
    assert.strictEqual(dupRes.success, true);
    assert.strictEqual(dupRes.status, 'DUPLICATE_SUCCESS');
    assert.strictEqual(payments[1].status, 'DUPLICATE_SUCCESS');
  });

  // 5. Email workers & in-flight pre-SMTP lock check
  await test('5. Email workers suppress ordinary queued emails (before claim & in-flight right before SMTP)', async () => {
    const users = new Map([
      [
        'u-active-then-locked',
        { id: 'u-active-then-locked', email: 'race@example.com', name: 'Race', isActive: true, deletionRequestedAt: null, anonymizedAt: null },
      ],
    ]);
    const outboxMap = new Map();
    const sentEmails = [];
    let lockMidFlight = false;

    const mockPrisma = {
      user: {
        findUnique: async ({ where }) => users.get(where.id) || null,
      },
      emailOutbox: {
        findUnique: async ({ where }) => outboxMap.get(where.id) || null,
        updateMany: async ({ where, data }) => {
          const rec = outboxMap.get(where.id);
          if (!rec) return { count: 0 };
          if (where.OR) {
            if (rec.status !== 'PENDING') return { count: 0 };
            rec.status = data.status;
            rec.attempts += 1;
            // Simulate deletion lock occurring right AFTER worker claims record and right BEFORE SMTP call
            if (lockMidFlight) {
              users.get('u-active-then-locked').isActive = false;
              users.get('u-active-then-locked').deletionRequestedAt = new Date();
            }
            return { count: 1 };
          }
          Object.assign(rec, data);
          return { count: 1 };
        },
        update: async ({ where, data }) => {
          const rec = outboxMap.get(where.id);
          Object.assign(rec, data);
          return rec;
        },
        findMany: async ({ where }) => {
          assert.ok(where.user, 'Stranded outbox query must filter out locked/deleted users');
          assert.strictEqual(where.user.isActive, true);
          assert.strictEqual(where.user.deletionRequestedAt, null);
          assert.strictEqual(where.user.anonymizedAt, null);
          return [];
        },
      },
    };

    const authModule = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrisma,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const outboxModule = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
    });

    const transporter = {
      sendMail: async (mail) => {
        sentEmails.push(mail);
        return { messageId: 'm1' };
      },
    };

    const loadWorker = (file) =>
      loadTsModule(file, {
        '@/lib/prisma': mockPrisma,
        '@/lib/outbox': outboxModule,
        '@/inngest/client': {
          inngest: { createFunction: (_cfg, handler) => handler },
        },
      });

    const verifWorker = loadWorker('src/inngest/functions/send-verification-email.ts');
    const welcomeWorker = loadWorker('src/inngest/functions/send-welcome-email.ts');
    const resetWorker = loadWorker('src/inngest/functions/send-password-reset-email.ts');

    // Case A: Mid-flight lock during verification worker
    lockMidFlight = true;
    outboxMap.set('obx-verif', {
      id: 'obx-verif',
      userId: 'u-active-then-locked',
      toEmail: 'race@example.com',
      status: 'PENDING',
      attempts: 0,
      encryptedPayload: outboxModule.encryptTokenPayload('111222'),
    });

    const resVerif = await verifWorker.processOutboxVerificationEmail('obx-verif', { transporter });
    assert.strictEqual(resVerif.status, 'SKIPPED');
    assert.strictEqual(resVerif.reason, 'ACCOUNT_LOCKED');
    assert.strictEqual(outboxMap.get('obx-verif').status, 'FAILED');
    assert.strictEqual(outboxMap.get('obx-verif').attempts, 3);
    assert.strictEqual(outboxMap.get('obx-verif').encryptedPayload, null);

    // Case B & C: Already locked user for welcome and password reset workers
    outboxMap.set('obx-welcome', {
      id: 'obx-welcome',
      userId: 'u-active-then-locked',
      toEmail: 'race@example.com',
      status: 'PENDING',
      attempts: 0,
      encryptedPayload: outboxModule.encryptTokenPayload(JSON.stringify({ type: 'WELCOME', name: 'Race' })),
    });
    const resWelcome = await welcomeWorker.processOutboxWelcomeEmail('obx-welcome', { transporter });
    assert.strictEqual(resWelcome.status, 'SKIPPED');
    assert.strictEqual(resWelcome.reason, 'ACCOUNT_LOCKED');

    outboxMap.set('obx-reset', {
      id: 'obx-reset',
      userId: 'u-active-then-locked',
      toEmail: 'race@example.com',
      status: 'PENDING',
      attempts: 0,
      encryptedPayload: outboxModule.encryptTokenPayload(JSON.stringify({ type: 'PASSWORD_RESET', code: '333444' })),
    });
    const resReset = await resetWorker.processOutboxPasswordResetEmail('obx-reset', { transporter });
    assert.strictEqual(resReset.status, 'SKIPPED');
    assert.strictEqual(resReset.reason, 'ACCOUNT_LOCKED');

    assert.strictEqual(sentEmails.length, 0, 'Zero ordinary emails may reach SMTP after account lock');
    await outboxModule.findStrandedPendingOutboxRecords(2, 50, mockPrisma);
  });

  // 6. confirmBookingPayment concurrency lock, CAS status guard, DUPLICATE_SUCCESS, and COMPLETED/NO_SHOW handling
  await test('6. confirmBookingPayment FOR UPDATE + conditional transition prevents EXPIRED overwrite, handles DUPLICATE_SUCCESS & COMPLETED/NO_SHOW', async () => {
    const users = new Map([
      ['u_active', { id: 'u_active', isActive: true, deletionRequestedAt: null, anonymizedAt: null }],
      ['u_locked', { id: 'u_locked', isActive: false, deletionRequestedAt: new Date(), anonymizedAt: null }],
    ]);
    const capUnit = { id: 'cu_race', capacity: 2, reserved: 0 };
    const bookingMap = new Map([
      [
        'bk_race',
        {
          id: 'bk_race',
          reference: 'GP-RACE1',
          customerId: 'u_locked',
          status: 'PENDING_PAYMENT',
          totalKobo: 1200000,
          units: [{ id: 'bu_race', capacityUnitId: 'cu_race', releasedAt: null, capacityUnit: capUnit }],
        },
      ],
      [
        'bk_completed',
        {
          id: 'bk_completed',
          reference: 'GP-DONE1',
          customerId: 'u_active',
          status: 'COMPLETED',
          totalKobo: 1200000,
          units: [],
        },
      ],
      [
        'bk_valid',
        {
          id: 'bk_valid',
          reference: 'GP-OK1',
          customerId: 'u_active',
          status: 'PENDING_PAYMENT',
          totalKobo: 1200000,
          units: [],
        },
      ],
    ]);
    const paymentMap = new Map([
      ['PAY-RACE', { id: 'p_race', reference: 'PAY-RACE', bookingId: 'bk_race', status: 'INITIATED' }],
      ['PAY-DONE', { id: 'p_done', reference: 'PAY-DONE', bookingId: 'bk_completed', status: 'INITIATED' }],
      ['PAY-ALREADY-DUP', { id: 'p_dup', reference: 'PAY-ALREADY-DUP', bookingId: 'bk_completed', status: 'DUPLICATE_SUCCESS' }],
      ['PAY-VALID', { id: 'p_ok', reference: 'PAY-VALID', bookingId: 'bk_valid', status: 'INITIATED' }],
    ]);

    let forUpdateLockCalls = 0;
    let simulateConcurrentExpiry = true;

    const txClient = {
      $queryRaw: async () => {
        forUpdateLockCalls++;
        return [{ id: 'locked' }];
      },
      user: { findUnique: async ({ where }) => users.get(where.id) || null },
      booking: {
        findUnique: async ({ where }) => {
          const b = bookingMap.get(where.id);
          return b ? { ...b } : null;
        },
        updateMany: async ({ where, data }) => {
          const b = bookingMap.get(where.id);
          // Simulate concurrent deletion/expiry winning right before conditional PENDING_PAYMENT -> CONFIRMED
          if (simulateConcurrentExpiry && where.id === 'bk_race') {
            b.status = 'EXPIRED';
            simulateConcurrentExpiry = false;
            return { count: 0 };
          }
          if (!b || (where.status && b.status !== where.status)) {
            return { count: 0 };
          }
          Object.assign(b, data);
          return { count: 1 };
        },
        update: async ({ where, data }) => {
          const b = bookingMap.get(where.id);
          Object.assign(b, data);
          return { ...b };
        },
      },
      payment: {
        update: async ({ where, data }) => {
          const p = [...paymentMap.values()].find((item) => item.id === where.id);
          Object.assign(p, data);
          return { ...p };
        },
      },
      capacityUnit: {
        findUnique: async () => ({ ...capUnit }),
      },
    };

    const mockPrisma = {
      payment: {
        findUnique: async ({ where }) => {
          const p = paymentMap.get(where.reference);
          return p ? { ...p, booking: bookingMap.get(p.bookingId) } : null;
        },
      },
      $transaction: async (fn) => fn(txClient),
    };

    const authModule = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrisma,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const paymentsModule = loadTsModule('src/lib/payments.ts', {
      '@/lib/prisma': mockPrisma,
      '@/lib/auth': authModule,
      '@/lib/capacity': { releaseExpiredHolds: async () => 0 },
      '@/lib/paystack': {
        initializePaystackTransaction: async () => ({}),
        verifyPaystackTransaction: async () => ({ data: {} }),
      },
    });

    const verifiedPayload = {
      id: 7777,
      status: 'success',
      currency: 'NGN',
      amount: 1200000,
      channel: 'card',
      gateway_response: 'Approved',
    };

    // A. Concurrent expiry wins CAS -> booking must NOT revert to CONFIRMED; flags NEEDS_ATTENTION & records SUCCEEDED
    const raceRes = await paymentsModule.confirmBookingPayment('PAY-RACE', { verifiedData: verifiedPayload });
    assert.strictEqual(forUpdateLockCalls, 1, 'FOR UPDATE row lock must be executed inside transaction');
    assert.strictEqual(raceRes.success, true);
    assert.strictEqual(raceRes.status, 'NEEDS_ATTENTION');
    assert.strictEqual(bookingMap.get('bk_race').status, 'NEEDS_ATTENTION');
    assert.strictEqual(paymentMap.get('PAY-RACE').status, 'SUCCEEDED');
    assert.strictEqual(capUnit.reserved, 0);

    // B. Duplicate payment on COMPLETED booking -> DUPLICATE_SUCCESS (never another SUCCEEDED)
    const doneRes = await paymentsModule.confirmBookingPayment('PAY-DONE', { verifiedData: verifiedPayload });
    assert.strictEqual(doneRes.status, 'DUPLICATE_SUCCESS');
    assert.strictEqual(paymentMap.get('PAY-DONE').status, 'DUPLICATE_SUCCESS');

    // C. Already DUPLICATE_SUCCESS payment -> ALREADY_PROCESSED before entering transaction
    const lockCallsBeforeDup = forUpdateLockCalls;
    const alreadyDupRes = await paymentsModule.confirmBookingPayment('PAY-ALREADY-DUP', {
      verifiedData: verifiedPayload,
    });
    assert.strictEqual(alreadyDupRes.status, 'ALREADY_PROCESSED');
    assert.strictEqual(forUpdateLockCalls, lockCallsBeforeDup);

    // D. Active customer valid PENDING_PAYMENT confirmation still succeeds
    const okRes = await paymentsModule.confirmBookingPayment('PAY-VALID', { verifiedData: verifiedPayload });
    assert.strictEqual(okRes.success, true);
    assert.strictEqual(okRes.status, 'CONFIRMED');
    assert.strictEqual(bookingMap.get('bk_valid').status, 'CONFIRMED');
    assert.strictEqual(paymentMap.get('PAY-VALID').status, 'SUCCEEDED');
  });

  // 7. suppressOutboxRecordIfUserLocked tolerates already-deleted EmailOutbox rows (updateMany count 0 & P2025)
  await test('7. suppressOutboxRecordIfUserLocked handles already-deleted EmailOutbox rows without throwing or triggering retries', async () => {
    const lockedUser = {
      id: 'u_deleted_race',
      isActive: false,
      deletionRequestedAt: new Date(),
      anonymizedAt: null,
    };

    // Case A: Mock with updateMany returning count: 0 (row deleted concurrently by Stage B)
    let updateManyCalled = 0;
    const mockPrismaUpdateMany = {
      user: { findUnique: async () => lockedUser },
      emailOutbox: {
        findUnique: async () => ({
          id: 'obx_gone_1',
          userId: lockedUser.id,
          toEmail: 'gone@example.com',
          status: 'PENDING',
          attempts: 0,
          encryptedPayload: 'cipher',
        }),
        updateMany: async ({ where }) => {
          updateManyCalled++;
          if (where.id === 'obx_gone_1' && !where.OR) {
            return { count: 0 }; // Simulates row deleted concurrently right after claim
          }
          return { count: 1 };
        },
        update: async () => {
          throw new Error('Should prefer updateMany over single update');
        },
      },
    };

    const authA = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrismaUpdateMany,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const outboxA = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': mockPrismaUpdateMany,
      '@/lib/auth': authA,
    });
    const workerA = loadTsModule('src/inngest/functions/send-verification-email.ts', {
      '@/lib/prisma': mockPrismaUpdateMany,
      '@/lib/outbox': outboxA,
      '@/inngest/client': { inngest: { createFunction: (_c, h) => h } },
    });

    const smtpSent = [];
    const resA = await workerA.processOutboxVerificationEmail('obx_gone_1', {
      transporter: {
        sendMail: async (m) => {
          smtpSent.push(m);
          return { messageId: 'm-never' };
        },
      },
    });
    assert.strictEqual(updateManyCalled, 1);
    assert.strictEqual(resA.success, true);
    assert.strictEqual(resA.status, 'SKIPPED');
    assert.strictEqual(resA.reason, 'ACCOUNT_LOCKED');
    assert.strictEqual(smtpSent.length, 0);

    // Case B: Fallback path without updateMany where update throws P2025
    const mockPrismaP2025 = {
      user: { findUnique: async () => lockedUser },
      emailOutbox: {
        update: async () => {
          const err = new Error('Record to update not found.');
          err.code = 'P2025';
          throw err;
        },
      },
    };
    const authB = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockPrismaP2025,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const outboxB = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': mockPrismaP2025,
      '@/lib/auth': authB,
    });

    const suppressedB = await outboxB.suppressOutboxRecordIfUserLocked(
      { id: 'obx_gone_2', userId: lockedUser.id },
      mockPrismaP2025
    );
    assert.strictEqual(suppressedB, true, 'P2025 must be treated cleanly as already deleted/suppressed');
  });

  console.log(`\n=== Stage A Test Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Stage A test suite crashed:', err);
  process.exit(1);
});
