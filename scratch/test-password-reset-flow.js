const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { hash, verify } = require('@node-rs/argon2');

console.log('=== GoodPets Task 5 Evidence 11: Password Reset & Global Session Revocation Tests ===\n');

process.env.AUTH_SECRET = 'super-secret-test-auth-encryption-key-32chars!';
process.env.VERIFICATION_CODE_SECRET = 'test-verification-secret-at-least-32-chars!!';
process.env.EMAIL_ALLOWLIST = '*@example.com';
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
      this.headers = new Map(Object.entries(init.headers || {}));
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

function createMockRequest(body, ip = '10.0.0.10') {
  return {
    headers: new Map([['x-test-client-ip', ip]]),
    json: async () => body,
    nextUrl: { searchParams: new URLSearchParams() },
  };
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

async function runTests() {
  const users = new Map();
  const sessions = new Map();
  const authTokens = new Map();
  const emailOutbox = new Map();
  const rateLimits = new Map();

  let seq = 1;
  const nextId = (prefix) => `${prefix}_${seq++}`;

  const oldPassword = 'OldSecurePassword#2026';
  const newPassword = 'NewSecurePassword#2026';
  const oldPasswordHash = await hash(oldPassword, {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });

  const userA = {
    id: 'usr_cust_reset_1',
    customerId: '4123',
    email: 'reset.customer@example.com',
    name: 'Reset Test Customer',
    phone: null,
    passwordHash: oldPasswordHash,
    role: 'CUSTOMER',
    isActive: true,
    sessionVersion: 1,
    emailVerified: new Date('2026-01-01T00:00:00Z'),
    deletionRequestedAt: null,
    scheduledPurgeAt: null,
    anonymizedAt: null,
    createdAt: new Date(),
  };

  const userUnverified = {
    id: 'usr_cust_unverified',
    customerId: '4124',
    email: 'unverified.customer@example.com',
    name: 'Unverified Customer',
    phone: null,
    passwordHash: oldPasswordHash,
    role: 'CUSTOMER',
    isActive: true,
    sessionVersion: 1,
    emailVerified: null,
    deletionRequestedAt: null,
    scheduledPurgeAt: null,
    anonymizedAt: null,
    createdAt: new Date(),
  };

  const userOther = {
    id: 'usr_cust_other',
    customerId: '4125',
    email: 'other.customer@example.com',
    name: 'Other Customer',
    phone: null,
    passwordHash: oldPasswordHash,
    role: 'CUSTOMER',
    isActive: true,
    sessionVersion: 1,
    emailVerified: new Date('2026-01-01T00:00:00Z'),
    deletionRequestedAt: null,
    scheduledPurgeAt: null,
    anonymizedAt: null,
    createdAt: new Date(),
  };

  users.set(userA.id, userA);
  users.set(userUnverified.id, userUnverified);
  users.set(userOther.id, userOther);

  function cloneUserSelect(user, select) {
    if (!user) return null;
    if (!select) return { ...user };
    const out = {};
    for (const k of Object.keys(select)) {
      if (select[k]) out[k] = user[k];
    }
    return out;
  }

  let currentCookieToken = null;
  let capturedResetCode = null;
  const sentEmails = [];
  let simulateBreached = false;

  const mockPrisma = {
    user: {
      findUnique: async ({ where, select }) => {
        let found = null;
        if (where.id) found = users.get(where.id) || null;
        if (!found && where.email) {
          for (const u of users.values()) {
            if (u.email === where.email) {
              found = u;
              break;
            }
          }
        }
        return cloneUserSelect(found, select);
      },
      findFirst: async ({ where, select }) => {
        for (const u of users.values()) {
          if (where.email && u.email !== where.email) continue;
          if (where.customerId && u.customerId !== where.customerId) continue;
          return cloneUserSelect(u, select);
        }
        return null;
      },
      update: async ({ where, data }) => {
        const u = users.get(where.id);
        if (!u) throw new Error('User not found');
        if (data.passwordHash !== undefined) u.passwordHash = data.passwordHash;
        if (data.sessionVersion?.increment) u.sessionVersion += data.sessionVersion.increment;
        return { ...u };
      },
    },
    session: {
      create: async ({ data, select }) => {
        const row = { id: nextId('sess'), ...data };
        sessions.set(row.id, row);
        return select ? cloneUserSelect(row, select) : { ...row };
      },
      findUnique: async ({ where, include }) => {
        for (const s of sessions.values()) {
          if (s.tokenHash === where.tokenHash) {
            const out = { ...s };
            if (include?.user) out.user = { ...users.get(s.userId) };
            return out;
          }
        }
        return null;
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, s] of sessions.entries()) {
          if (where.userId && s.userId !== where.userId) continue;
          if (where.tokenHash && s.tokenHash !== where.tokenHash) continue;
          sessions.delete(id);
          count++;
        }
        return { count };
      },
      updateMany: async () => ({ count: 1 }),
    },
    authToken: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const t of authTokens.values()) {
          if (where.userId && t.userId !== where.userId) continue;
          if (where.purpose && t.purpose !== where.purpose) continue;
          if (where.tokenHash && t.tokenHash !== where.tokenHash) continue;
          if (where.usedAt === null && t.usedAt !== null) continue;
          if (where.expiresAt?.gt && !(t.expiresAt > where.expiresAt.gt)) continue;
          if (data.expiresAt !== undefined) t.expiresAt = data.expiresAt;
          if (data.usedAt !== undefined) t.usedAt = data.usedAt;
          count++;
        }
        return { count };
      },
      findFirst: async ({ where }) => {
        for (const t of authTokens.values()) {
          if (where.userId && t.userId !== where.userId) continue;
          if (where.purpose && t.purpose !== where.purpose) continue;
          if (where.tokenHash && t.tokenHash !== where.tokenHash) continue;
          return { ...t };
        }
        return null;
      },
      upsert: async ({ where, create, update }) => {
        for (const t of authTokens.values()) {
          if (t.tokenHash === where.tokenHash) {
            Object.assign(t, update);
            return { ...t };
          }
        }
        const row = { id: nextId('tok'), createdAt: new Date(), ...create };
        authTokens.set(row.id, row);
        return { ...row };
      },
    },
    emailOutbox: {
      create: async ({ data }) => {
        const row = { id: nextId('outbox'), createdAt: new Date(), updatedAt: new Date(), ...data };
        emailOutbox.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }) => {
        const row = emailOutbox.get(where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }) => {
        const row = emailOutbox.get(where.id);
        if (!row) return { count: 0 };
        if (row.status !== 'PENDING') return { count: 0 };
        row.status = data.status;
        row.attempts += 1;
        return { count: 1 };
      },
      update: async ({ where, data }) => {
        const row = emailOutbox.get(where.id);
        Object.assign(row, data);
        return { ...row };
      },
    },
    $transaction: async (fn) => {
      // Snapshot rollback support if fn throws
      const snapUsers = new Map([...users.entries()].map(([k, v]) => [k, { ...v }]));
      const snapSessions = new Map([...sessions.entries()].map(([k, v]) => [k, { ...v }]));
      const snapTokens = new Map([...authTokens.entries()].map(([k, v]) => [k, { ...v }]));
      try {
        return await fn(mockPrisma);
      } catch (err) {
        for (const [k, v] of snapUsers) {
          const cur = users.get(k);
          if (cur) Object.assign(cur, v);
          else users.set(k, v);
        }
        sessions.clear(); for (const [k, v] of snapSessions) sessions.set(k, v);
        authTokens.clear(); for (const [k, v] of snapTokens) authTokens.set(k, v);
        throw err;
      }
    },
  };

  const mockRateLimit = {
    RateLimitPurpose: {},
    RateLimitExceededError: class RateLimitExceededError extends Error {
      constructor(retryAfterSeconds) {
        super('Rate limit exceeded.');
        this.retryAfterSeconds = retryAfterSeconds;
      }
    },
    RateLimitClientIpError: class RateLimitClientIpError extends Error {},
    RateLimitConfigError: class RateLimitConfigError extends Error {},
    RateLimitUnavailableError: class RateLimitUnavailableError extends Error {},
    getClientIp: (req) => req?.headers?.get('x-test-client-ip') || '127.0.0.1',
    deriveRateLimitKey: (purpose, value) => `${purpose}:${value}`,
    reserveRateLimits: async (rules) => {
      for (const r of rules) {
        const entry = rateLimits.get(r.key) || { count: 0 };
        entry.count += 1;
        rateLimits.set(r.key, entry);
        if (entry.count > r.limit) {
          throw new mockRateLimit.RateLimitExceededError(r.windowSeconds);
        }
      }
      return [];
    },
    releaseRateLimitReservations: async () => {},
    decrementRateLimits: async () => {},
  };

  const mockOutbox = loadTsModule('src/lib/outbox.ts', {
    '@/lib/prisma': { __esModule: true, default: mockPrisma, prisma: mockPrisma },
    '@prisma/client': { Prisma: {} },
  });

  const emailModule = loadTsModule('src/lib/email.ts', {
    '@/lib/outbox': mockOutbox,
    nodemailer: {
      createTransport: () => ({
        sendMail: async (mail) => {
          sentEmails.push(mail);
          const match = mail.text.match(/PASSWORD RESET CODE:\s*(\d{6})/);
          if (match) capturedResetCode = match[1];
          return { messageId: 'msg-test-1' };
        },
      }),
    },
  });

  // Override SMTP config getter via process.env
  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_USER = 'mailer@example.com';
  process.env.SMTP_PASS = 'secret';

  const authModule = loadTsModule('src/lib/auth.ts', {
    'next/headers': {
      cookies: () => ({
        get: (name) =>
          name === 'goodpets_session' && currentCookieToken
            ? { value: currentCookieToken }
            : undefined,
      }),
    },
    '@/lib/prisma': { __esModule: true, default: mockPrisma, prisma: mockPrisma },
    '@prisma/client': { Prisma: {} },
  });

  const tokensModule = loadTsModule('src/lib/tokens.ts', {
    '@/lib/prisma': { __esModule: true, default: mockPrisma, prisma: mockPrisma },
    '@/lib/outbox': mockOutbox,
    '@/lib/auth': authModule,
    '@prisma/client': { Prisma: {} },
  });

  const passwordResetWorker = loadTsModule(
    'src/inngest/functions/send-password-reset-email.ts',
    {
      inngest: { NonRetriableError: Error, RetryAfterError: Error },
      '@/inngest/client': { inngest: { createFunction: () => ({}), send: async () => {} } },
      '@/lib/prisma': { __esModule: true, default: mockPrisma, prisma: mockPrisma },
      '@/lib/outbox': mockOutbox,
      '@/lib/email': emailModule,
    }
  );

  // Mock inngest client so route exercises immediate direct fallback SMTP outbox delivery
  const sharedRouteMocks = {
    'next/server': createNextServerStub(),
    'next/headers': {
      cookies: () => ({
        get: (name) =>
          name === 'goodpets_session' && currentCookieToken
            ? { value: currentCookieToken }
            : undefined,
      }),
    },
    '@/lib/prisma': { __esModule: true, default: mockPrisma, prisma: mockPrisma },
    '@/lib/auth': authModule,
    '@/lib/tokens': tokensModule,
    '@/lib/outbox': mockOutbox,
    '@/lib/rate-limit': mockRateLimit,
    '@/lib/breached-password': {
      isPasswordBreached: async () => simulateBreached,
      BreachedPasswordServiceError: class BreachedPasswordServiceError extends Error {},
    },
    '@/inngest/client': {
      inngest: {
        send: async () => {
          throw new Error('Inngest dev server disabled in unit test — fallback');
        },
      },
    },
    '@/inngest/functions/send-password-reset-email': passwordResetWorker,
    '@prisma/client': { Prisma: {} },
  };

  const requestRoute = loadTsModule(
    'src/app/api/auth/password-reset/request/route.ts',
    sharedRouteMocks
  );
  const completeRoute = loadTsModule(
    'src/app/api/auth/password-reset/complete/route.ts',
    sharedRouteMocks
  );
  const signinRoute = loadTsModule('src/app/api/auth/signin/route.ts', sharedRouteMocks);

  // -------------------------------------------------------------------------
  // Test 1: Generic response for nonexistent, unverified, and verified emails
  // -------------------------------------------------------------------------
  const missingReq = await requestRoute.POST(
    createMockRequest({ email: 'does.not.exist@example.com' }, '10.0.0.1')
  );
  const missingBody = await missingReq.json();
  assert.strictEqual(missingReq.status, 200);
  assert.strictEqual(sentEmails.length, 0, 'Nonexistent email must send 0 emails');

  const unverReq = await requestRoute.POST(
    createMockRequest({ email: userUnverified.email }, '10.0.0.2')
  );
  const unverBody = await unverReq.json();
  assert.strictEqual(unverReq.status, 200);
  assert.strictEqual(sentEmails.length, 0, 'Unverified customer reset request sends 0 emails');

  const validReq = await requestRoute.POST(
    createMockRequest({ email: userA.email }, '10.0.0.3')
  );
  const validBody = await validReq.json();
  assert.strictEqual(validReq.status, 200);
  assert.deepStrictEqual(validBody, missingBody, 'Existing and nonexistent responses must be identical');
  assert.deepStrictEqual(validBody, unverBody, 'Verified and unverified responses must be identical');
  assert.strictEqual(sentEmails.length, 1, 'Reset email dispatched for eligible verified user');
  assert.ok(/^\d{6}$/.test(capturedResetCode), 'Dispatched email contains 6-digit code');

  // Verify raw code is NEVER stored in plaintext in AuthToken or EmailOutbox
  assert.strictEqual(authTokens.size, 1);
  const storedToken = [...authTokens.values()][0];
  assert.strictEqual(storedToken.purpose, 'PASSWORD_RESET');
  assert.notStrictEqual(storedToken.tokenHash, capturedResetCode, 'Raw reset code must NOT be stored');
  assert.strictEqual(storedToken.usedAt, null);
  const storedOutbox = [...emailOutbox.values()][0];
  assert.strictEqual(storedOutbox.status, 'SENT');
  assert.strictEqual(storedOutbox.encryptedPayload, null, 'Encrypted payload purged after send');
  console.log('✓ Test 1 passed: Generic anti-enumeration response, secure HMAC token storage, and outbox email dispatch');

  // -------------------------------------------------------------------------
  // Test 2: Re-requesting invalidates old token; rate limit triggers at >3/hr
  // -------------------------------------------------------------------------
  const firstCode = capturedResetCode;
  const secondReq = await requestRoute.POST(
    createMockRequest({ email: userA.email }, '10.0.0.3')
  );
  assert.strictEqual(secondReq.status, 200);
  const secondCode = capturedResetCode;
  assert.strictEqual(sentEmails.length, 2);

  // Verify first token was expired (unless identical random code by 1-in-900k coincidence)
  if (firstCode !== secondCode) {
    const firstHash = tokensModule.hashPasswordResetCode(userA.id, firstCode);
    const oldRow = [...authTokens.values()].find((t) => t.tokenHash === firstHash);
    assert.ok(oldRow.expiresAt <= new Date(), 'Previous reset code invalidated when new code requested');
  }

  // 3rd request passes, 4th hits 429 rate limit
  await requestRoute.POST(createMockRequest({ email: userA.email }, '10.0.0.3'));
  const latestValidCode = capturedResetCode;
  const fourthReq = await requestRoute.POST(createMockRequest({ email: userA.email }, '10.0.0.3'));
  assert.strictEqual(fourthReq.status, 429, '4th reset request within hour hits rate limit');
  assert.ok(fourthReq.headers.get('Retry-After'), '429 includes Retry-After header');
  console.log('✓ Test 2 passed: Re-issuance invalidates prior token and rate-limit enforces 429');

  // -------------------------------------------------------------------------
  // Test 3: Two active sessions exist before reset; BOTH invalidated by reset
  // -------------------------------------------------------------------------
  const sess1 = await authModule.createUserSession({
    id: userA.id,
    role: userA.role,
    sessionVersion: userA.sessionVersion,
  });
  const sess2 = await authModule.createUserSession({
    id: userA.id,
    role: userA.role,
    sessionVersion: userA.sessionVersion,
  });
  const sessOther = await authModule.createUserSession({
    id: userOther.id,
    role: userOther.role,
    sessionVersion: userOther.sessionVersion,
  });

  currentCookieToken = sess1.rawToken;
  assert.strictEqual((await authModule.requireUser())?.id, userA.id, 'Session 1 active before reset');
  currentCookieToken = sess2.rawToken;
  assert.strictEqual((await authModule.requireUser())?.id, userA.id, 'Session 2 active before reset');
  assert.strictEqual(
    [...sessions.values()].filter((s) => s.userId === userA.id).length,
    2,
    'Two active sessions exist for User A in DB'
  );

  // Wrong code and nonexistent email produce identical generic HTTP 400 INVALID_CODE
  const badCodeRes = await completeRoute.POST(
    createMockRequest(
      {
        email: userA.email,
        code: '000000' === latestValidCode ? '000001' : '000000',
        password: newPassword,
        confirmPassword: newPassword,
      },
      '10.0.0.20'
    )
  );
  const badCodeBody = await badCodeRes.json();
  const missingCompleteRes = await completeRoute.POST(
    createMockRequest(
      {
        email: 'nobody@example.com',
        code: '123456',
        password: newPassword,
        confirmPassword: newPassword,
      },
      '10.0.0.21'
    )
  );
  const missingCompleteBody = await missingCompleteRes.json();
  assert.strictEqual(badCodeRes.status, 400);
  assert.strictEqual(missingCompleteRes.status, 400);
  assert.deepStrictEqual(
    badCodeBody,
    missingCompleteBody,
    'Invalid code and nonexistent email return identical generic error'
  );

  // Valid password reset completion
  const versionBefore = userA.sessionVersion;
  const completeRes = await completeRoute.POST(
    createMockRequest(
      {
        email: userA.email,
        code: latestValidCode,
        password: newPassword,
        confirmPassword: newPassword,
      },
      '10.0.0.22'
    )
  );
  const completeBody = await completeRes.json();
  assert.strictEqual(completeRes.status, 200);
  assert.strictEqual(completeBody.success, true);
  assert.strictEqual(completeRes.cookies._cookies.get('goodpets_session').opts.maxAge, 0);

  // Verify Argon2id password updated & sessionVersion incremented
  const updatedUserA = users.get(userA.id);
  assert.notStrictEqual(updatedUserA.passwordHash, oldPasswordHash);
  assert.strictEqual(await verify(updatedUserA.passwordHash, newPassword), true, 'New Argon2id hash verifies');
  assert.strictEqual(await verify(updatedUserA.passwordHash, oldPassword), false, 'Old password rejected');
  assert.strictEqual(updatedUserA.sessionVersion, versionBefore + 1, 'User.sessionVersion incremented');

  // Verify ALL Session rows for User A are deleted, while User Other's session remains intact
  assert.strictEqual(
    [...sessions.values()].filter((s) => s.userId === userA.id).length,
    0,
    'All User A Session rows deleted'
  );
  assert.strictEqual(
    [...sessions.values()].filter((s) => s.userId === userOther.id).length,
    1,
    'Other users sessions untouched'
  );

  // BOTH previous tokens are rejected immediately
  currentCookieToken = sess1.rawToken;
  assert.strictEqual(await authModule.requireUser(), null, 'Session 1 rejected after password reset');
  currentCookieToken = sess2.rawToken;
  assert.strictEqual(await authModule.requireUser(), null, 'Session 2 rejected after password reset');
  currentCookieToken = sessOther.rawToken;
  assert.strictEqual((await authModule.requireUser())?.id, userOther.id, 'Other user session still valid');

  // Old password sign-in fails; new password sign-in succeeds
  const oldSignIn = await signinRoute.POST(
    createMockRequest(
      { email: userA.email, customerId: userA.customerId, password: oldPassword },
      '10.0.0.23'
    )
  );
  assert.strictEqual(oldSignIn.status, 401, 'Old password must fail sign-in after reset');
  const newSignIn = await signinRoute.POST(
    createMockRequest(
      { email: userA.email, customerId: userA.customerId, password: newPassword },
      '10.0.0.24'
    )
  );
  assert.strictEqual(newSignIn.status, 200, 'New password succeeds sign-in after reset');
  console.log('✓ Test 3 passed: Valid reset updates Argon2id hash, increments sessionVersion, deletes all user sessions, and invalidates both active cookies');

  // -------------------------------------------------------------------------
  // Test 4: Reused token rejected (409) & Expired token rejected (410)
  // -------------------------------------------------------------------------
  const reuseRes = await completeRoute.POST(
    createMockRequest(
      {
        email: userA.email,
        code: latestValidCode,
        password: 'AnotherPassword#2026',
        confirmPassword: 'AnotherPassword#2026',
      },
      '10.0.0.25'
    )
  );
  assert.strictEqual(reuseRes.status, 409, 'Reused reset token must fail with HTTP 409');

  // Create an expired PASSWORD_RESET token directly via createPasswordResetCodeRecord + past expiresAt
  const expiredCode = '847291';
  const expTok = await tokensModule.createPasswordResetCodeRecord(userA.id, expiredCode, mockPrisma);
  const expRow = authTokens.get(expTok.id);
  expRow.expiresAt = new Date(Date.now() - 60 * 1000);

  const expiredRes = await completeRoute.POST(
    createMockRequest(
      {
        email: userA.email,
        code: expiredCode,
        password: 'AnotherPassword#2026',
        confirmPassword: 'AnotherPassword#2026',
      },
      '10.0.0.26'
    )
  );
  assert.strictEqual(expiredRes.status, 410, 'Expired reset token must fail with HTTP 410');

  // Breached password fails with 400; mismatch fails with 400
  simulateBreached = true;
  const breachedRes = await completeRoute.POST(
    createMockRequest(
      {
        email: userA.email,
        code: '999888',
        password: 'Password123!',
        confirmPassword: 'Password123!',
      },
      '10.0.0.27'
    )
  );
  assert.strictEqual(breachedRes.status, 400);
  simulateBreached = false;

  const mismatchRes = await completeRoute.POST(
    createMockRequest(
      {
        email: userA.email,
        code: '999888',
        password: 'ValidPass123!',
        confirmPassword: 'DifferentPass123!',
      },
      '10.0.0.28'
    )
  );
  assert.strictEqual(mismatchRes.status, 400);
  console.log('✓ Test 4 passed: Reused (409), expired (410), breached (400), and mismatched passwords rejected');

  // -------------------------------------------------------------------------
  // Test 5: Reset completion rate limiting (5/15m per email)
  // -------------------------------------------------------------------------
  let rateLimitedHit = false;
  for (let i = 0; i < 6; i++) {
    const r = await completeRoute.POST(
      createMockRequest(
        {
          email: 'ratelimit.reset@example.com',
          code: '111222',
          password: 'ValidPass123!',
          confirmPassword: 'ValidPass123!',
        },
        `10.0.1.${i}`
      )
    );
    if (r.status === 429) {
      rateLimitedHit = true;
      break;
    }
  }
  assert.strictEqual(rateLimitedHit, true, 'Completion endpoint enforces per-email rate limit (429)');
  console.log('✓ Test 5 passed: Reset completion attempts are rate-limited (429)');

  // -------------------------------------------------------------------------
  // Test 6: UI /auth?mode=reset interacts with request -> complete -> done cleanly
  // -------------------------------------------------------------------------
  const storageMap = new Map([['goodpets_customer_session', JSON.stringify({ id: userA.id })]]);
  global.window = { location: { search: '?mode=reset' } };
  global.sessionStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  const fetchCalls = [];
  global.fetch = async (url, opts) => {
    fetchCalls.push({ url, body: JSON.parse(opts.body) });
    if (url === '/api/auth/password-reset/request') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: 'If an active account exists for this email address, a 6-digit password reset code has been sent.',
        }),
      };
    }
    if (url === '/api/auth/password-reset/complete') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          message: 'Your password has been reset and all active sessions have been signed out.',
        }),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const hooks = [];
  let cursor = 0;
  let tree = null;
  const reactRuntime = {
    useState: (initial) => {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = { v: typeof initial === 'function' ? initial() : initial };
      return [hooks[idx].v, (u) => { hooks[idx].v = typeof u === 'function' ? u(hooks[idx].v) : u; }];
    },
    Suspense: ({ children }) => children,
  };
  const jsxFactory = (type, props, key) => ({ type, props: props || {}, key });
  const searchParamsObj = new URLSearchParams('mode=reset&returnUrl=%2Fbook');
  const zustandMock = {
    create: (initializer) => {
      let state;
      const listeners = new Set();
      const setState = (partial, replace) => {
        const next = typeof partial === 'function' ? partial(state) : partial;
        const merged = replace ? next : Object.assign({}, state, next);
        if (merged !== state) {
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
      const useStore = (selector = (value) => value) => selector(getState());
      Object.assign(useStore, api);
      return useStore;
    },
  };

  const authPageMod = loadTsModule('src/app/auth/page.tsx', {
    react: { ...reactRuntime, default: reactRuntime },
    'react/jsx-runtime': { Fragment: Symbol('Fragment'), jsx: jsxFactory, jsxs: jsxFactory },
    zustand: zustandMock,
    'next/image': { default: (props) => ({ type: 'img', props }) },
    'next/link': { default: (props) => ({ type: 'a', props }) },
    '@/app/ToastProvider': { useToast: () => ({ showToast: () => '' }) },
    'next/navigation': {
      useRouter: () => ({ push: () => {} }),
      usePathname: () => '/auth',
      useSearchParams: () => searchParamsObj,
    },
  });

  const AuthPage = authPageMod.default;
  const renderAuth = () => {
    cursor = 0;
    const rootEl = AuthPage({});
    // Evaluate AuthContent inner component inside <div><Suspense><AuthContent /></Suspense></div>
    tree = rootEl.props.children.props.children.type({});
  };

  renderAuth();
  const reqForm = findElements(tree, (n) => n.type === 'form')[0];
  const emailInput = findElements(reqForm, (n) => n.props?.id === 'auth-reset-email')[0];
  emailInput.props.onChange({ target: { value: userA.email } });
  renderAuth();
  await findElements(tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  renderAuth();

  assert.strictEqual(fetchCalls[0].url, '/api/auth/password-reset/request');
  const codeInput = findElements(tree, (n) => n.props?.id === 'auth-reset-code')[0];
  assert.ok(codeInput, 'Request submission advances to 6-digit code & new password completion form');

  codeInput.props.onChange({ target: { value: '654321' } });
  findElements(tree, (n) => n.props?.id === 'auth-reset-new-password')[0].props.onChange({
    target: { value: newPassword },
  });
  findElements(tree, (n) => n.props?.id === 'auth-reset-confirm-password')[0].props.onChange({
    target: { value: newPassword },
  });
  renderAuth();

  await findElements(tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  renderAuth();

  assert.strictEqual(fetchCalls[1].url, '/api/auth/password-reset/complete');
  assert.strictEqual(fetchCalls[1].body.code, '654321');
  assert.strictEqual(
    global.sessionStorage.getItem('goodpets_customer_session'),
    null,
    'UI clears local sessionStorage auth upon reset completion'
  );
  assert.ok(extractText(tree).includes('Sign In with New Password'), 'Displays post-reset Sign In CTA');
  console.log('✓ Test 6 passed: /auth?mode=reset UI completes request -> code/password completion -> sessionStorage clear -> Sign In link');

  console.log('\nALL 6 PASSWORD RESET & GLOBAL SESSION REVOCATION TESTS PASSED.');
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
