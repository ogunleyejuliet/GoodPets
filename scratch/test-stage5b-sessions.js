const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { hash } = require('@node-rs/argon2');

console.log('=== GoodPets Task 5 Step 5B: Database-Backed Session Security Test Suite ===\n');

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
      const mappedTs = path.resolve(ROOT, mappedRel + '.ts');
      if (fs.existsSync(mappedTs)) {
        return loadTsModule(path.relative(ROOT, mappedTs), customMocks);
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
    async json() {
      return JSON.parse(this._body);
    }
    static json(body, init = {}) {
      return new MockNextResponse(JSON.stringify(body), init);
    }
  }

  return {
    NextResponse: MockNextResponse,
    NextRequest: class MockNextRequest {},
  };
}

function createMockRequest(body, headers = {}) {
  const lowered = new Map();
  for (const [k, v] of Object.entries(headers)) {
    lowered.set(k.toLowerCase(), v);
  }
  return {
    headers: {
      get(name) {
        return lowered.has(name.toLowerCase()) ? lowered.get(name.toLowerCase()) : null;
      },
    },
    async json() {
      return body;
    },
  };
}

function applySelect(obj, select) {
  if (!select) return { ...obj };
  const res = {};
  for (const k of Object.keys(select)) {
    if (select[k]) res[k] = obj[k];
  }
  return res;
}

async function runTests() {
  const testPassword = 'Password123!';
  const passwordHash = await hash(testPassword, {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });

  const mockUsers = new Map(); // id -> user
  const mockSessions = new Map(); // id -> session
  let sessionUpdateManyCalls = 0;

  function findUser({ id, email }) {
    if (id) return mockUsers.get(id) || null;
    if (email) {
      const normalized = email.toLowerCase();
      for (const u of mockUsers.values()) {
        if (u.email === normalized) return u;
      }
    }
    return null;
  }

  const dbOperations = {
    user: {
      async findUnique({ where, select }) {
        const u = findUser(where);
        return u ? applySelect(u, select) : null;
      },
      async update({ where, data }) {
        const u = findUser(where);
        if (!u) throw new Error(`User not found: ${JSON.stringify(where)}`);
        if (data.sessionVersion && typeof data.sessionVersion === 'object' && data.sessionVersion.increment) {
          u.sessionVersion += data.sessionVersion.increment;
        }
        for (const [k, v] of Object.entries(data)) {
          if (k !== 'sessionVersion' || typeof v === 'number') {
            u[k] = v;
          }
        }
        return { ...u };
      },
    },
    session: {
      async create({ data, select }) {
        const id = `sess_${mockSessions.size + 1}_${crypto.randomBytes(4).toString('hex')}`;
        const record = { id, ...data };
        mockSessions.set(id, record);
        return applySelect(record, select);
      },
      async findUnique({ where, include }) {
        let found = null;
        for (const s of mockSessions.values()) {
          if (where.tokenHash && s.tokenHash === where.tokenHash) {
            found = s;
            break;
          }
          if (where.id && s.id === where.id) {
            found = s;
            break;
          }
        }
        if (!found) return null;
        const result = { ...found };
        if (include && include.user) {
          const u = findUser({ id: found.userId });
          result.user = u ? applySelect(u, include.user.select) : null;
        }
        return result;
      },
      async updateMany({ where, data }) {
        sessionUpdateManyCalls++;
        let count = 0;
        for (const s of mockSessions.values()) {
          if (where.id && s.id !== where.id) continue;
          if (where.lastActiveAt && where.lastActiveAt.lte) {
            if (!(s.lastActiveAt <= where.lastActiveAt.lte)) continue;
          }
          Object.assign(s, data);
          count++;
        }
        return { count };
      },
      async deleteMany({ where }) {
        let count = 0;
        for (const [id, s] of mockSessions.entries()) {
          if (where.tokenHash && s.tokenHash !== where.tokenHash) continue;
          if (where.userId && s.userId !== where.userId) continue;
          mockSessions.delete(id);
          count++;
        }
        return { count };
      },
    },
  };

  const mockPrisma = {
    ...dbOperations,
    async $transaction(fn) {
      return await fn(dbOperations);
    },
  };

  let currentCookieToken;
  const mockNextHeaders = {
    cookies: () => ({
      get: (name) => {
        if (name === 'goodpets_session' && currentCookieToken !== undefined) {
          return { name, value: currentCookieToken };
        }
        return undefined;
      },
    }),
  };

  const nextServerStub = createNextServerStub();
  const mockRateLimit = {
    getClientIp: () => '127.0.0.1',
    deriveRateLimitKey: (p, id) => `mock:${p}:${id}`,
    reserveRateLimits: async () => [{ key: 'mock', windowStart: new Date() }],
    decrementRateLimits: async () => {},
    redactKeyForLog: (k) => k,
  };

  const authModule = loadTsModule('src/lib/auth.ts', {
    '@/lib/prisma': mockPrisma,
    'next/headers': mockNextHeaders,
  });

  const signinRoute = loadTsModule('src/app/api/auth/signin/route.ts', {
    '@/lib/prisma': mockPrisma,
    '@/lib/auth': authModule,
    '@/lib/rate-limit': mockRateLimit,
    'next/server': nextServerStub,
  });

  const signoutRoute = loadTsModule('src/app/api/auth/signout/route.ts', {
    '@/lib/auth': authModule,
    'next/headers': mockNextHeaders,
    'next/server': nextServerStub,
  });

  // Seed users
  const customerUser = {
    id: 'usr_cust_1',
    customerId: '1234',
    email: 'ada@example.com',
    name: 'Ada Obi',
    phone: '08011111111',
    passwordHash,
    role: 'CUSTOMER',
    isActive: true,
    deletionRequestedAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    emailVerified: new Date('2026-11-25T10:00:00Z'),
    createdAt: new Date('2026-11-25T09:00:00Z'),
  };
  mockUsers.set(customerUser.id, customerUser);

  const frontDeskUser = {
    id: 'usr_fd_1',
    customerId: null,
    email: 'desk@goodpets.ng',
    name: 'Tola Front Desk',
    phone: '08022222222',
    passwordHash,
    role: 'FRONT_DESK',
    isActive: true,
    deletionRequestedAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    emailVerified: null,
    createdAt: new Date('2026-11-25T09:00:00Z'),
  };
  mockUsers.set(frontDeskUser.id, frontDeskUser);

  const managerUser = {
    id: 'usr_mgr_1',
    customerId: null,
    email: 'manager@goodpets.ng',
    name: 'Kunle Manager',
    phone: '08033333333',
    passwordHash,
    role: 'MANAGER',
    isActive: true,
    deletionRequestedAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    emailVerified: null,
    createdAt: new Date('2026-11-25T09:00:00Z'),
  };
  mockUsers.set(managerUser.id, managerUser);

  const unverifiedCustomer = {
    id: 'usr_unver_1',
    customerId: '5678',
    email: 'unverified@example.com',
    name: 'Unverified',
    phone: null,
    passwordHash,
    role: 'CUSTOMER',
    isActive: true,
    deletionRequestedAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    emailVerified: null,
    createdAt: new Date(),
  };
  mockUsers.set(unverifiedCustomer.id, unverifiedCustomer);

  // -------------------------------------------------------------------------
  // 1, 2, 3, 4, 5, 7: Sign-in tokens, SHA-256 DB storage, cookie flags, 30d CUSTOMER expiry
  // -------------------------------------------------------------------------
  const signInRes1 = await signinRoute.POST(
    createMockRequest({
      email: customerUser.email,
      customerId: customerUser.customerId,
      password: testPassword,
    })
  );
  assert.strictEqual(signInRes1.status, 200);
  const body1 = await signInRes1.json();
  const cookie1 = signInRes1.cookies._cookies.get('goodpets_session');
  assert.ok(cookie1, 'goodpets_session cookie must be set');

  const rawToken1 = cookie1.val;
  assert.ok(typeof rawToken1 === 'string' && rawToken1.length >= 43);
  assert.ok(!rawToken1.includes('.'), 'Opaque token must not use legacy JWT-style dot format');
  assert.strictEqual(JSON.stringify(body1).includes(rawToken1), false, 'Raw token must not leak in JSON response');

  // Cookie flags
  assert.strictEqual(cookie1.opts.httpOnly, true);
  assert.strictEqual(cookie1.opts.sameSite, 'lax');
  assert.strictEqual(cookie1.opts.path, '/');
  assert.strictEqual(cookie1.opts.secure, false, 'secure flag must be false when NODE_ENV !== production');
  assert.strictEqual(cookie1.opts.maxAge, 30 * 24 * 60 * 60, 'CUSTOMER cookie lifetime must be 30 days');

  // Verify production cookie flag
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  assert.strictEqual(authModule.getSessionCookieOptions(30).secure, true, 'secure flag must be true in production');
  process.env.NODE_ENV = prevEnv;

  // Verify SHA-256 only stored in DB + DB expiry matches cookie maxAge
  const expectedHash1 = crypto.createHash('sha256').update(rawToken1).digest('hex');
  const dbSessionsArr1 = [...mockSessions.values()];
  assert.strictEqual(dbSessionsArr1.length, 1);
  const sess1 = dbSessionsArr1[0];
  assert.strictEqual(sess1.tokenHash, expectedHash1, 'Session.tokenHash must be SHA-256 hex digest');
  assert.strictEqual(sess1.tokenHash === rawToken1, false, 'Raw token must never be stored in DB');
  const dbTtlSeconds1 = Math.round((sess1.expiresAt.getTime() - sess1.createdAt.getTime()) / 1000);
  assert.strictEqual(dbTtlSeconds1, cookie1.opts.maxAge, 'DB expiresAt must match cookie maxAge');

  // Second sign-in for same user produces distinct random token
  const signInRes2 = await signinRoute.POST(
    createMockRequest({
      email: customerUser.email,
      customerId: customerUser.customerId,
      password: testPassword,
    })
  );
  assert.strictEqual(signInRes2.status, 200);
  const rawToken2 = signInRes2.cookies._cookies.get('goodpets_session').val;
  assert.notStrictEqual(rawToken1, rawToken2, 'Each sign-in must generate a distinct random token');
  assert.strictEqual(mockSessions.size, 2);
  console.log('[PASS] Tests 1-5 & 7: Distinct CSPRNG tokens, SHA-256 DB storage, cookie flags, 30d CUSTOMER expiry & DB parity');

  // -------------------------------------------------------------------------
  // 6 & 7: FRONT_DESK and MANAGER expiry is 8 hours and matches DB
  // -------------------------------------------------------------------------
  for (const staff of [frontDeskUser, managerUser]) {
    const res = await signinRoute.POST(createMockRequest({ email: staff.email, password: testPassword }));
    assert.strictEqual(res.status, 200);
    const cookie = res.cookies._cookies.get('goodpets_session');
    assert.strictEqual(cookie.opts.maxAge, 8 * 60 * 60, `${staff.role} lifetime must be 8 hours`);
    const hashVal = crypto.createHash('sha256').update(cookie.val).digest('hex');
    const sess = [...mockSessions.values()].find((s) => s.tokenHash === hashVal);
    assert.ok(sess);
    assert.strictEqual(Math.round((sess.expiresAt.getTime() - sess.createdAt.getTime()) / 1000), 8 * 60 * 60);
  }
  console.log('[PASS] Tests 6 & 7: FRONT_DESK and MANAGER expiry is 8 hours and matches DB expiresAt');

  // -------------------------------------------------------------------------
  // 8, 9, 10: Valid session authenticates, fixed expiry does not slide, 5m lastActiveAt throttle
  // -------------------------------------------------------------------------
  currentCookieToken = rawToken1;
  sessionUpdateManyCalls = 0;
  const originalExpiresAtMs = sess1.expiresAt.getTime();

  const authUser = await authModule.requireUser();
  assert.ok(authUser !== null);
  assert.strictEqual(authUser.id, customerUser.id);
  assert.strictEqual(authUser.customerId, customerUser.customerId);
  assert.strictEqual(authUser.email, customerUser.email);
  assert.strictEqual(authUser.role, 'CUSTOMER');
  assert.strictEqual(sessionUpdateManyCalls, 0, 'Fresh session (<5m) must not trigger lastActiveAt DB write');

  // Simulate 3 minutes elapsed (< 5 min throttle)
  sess1.lastActiveAt = new Date(Date.now() - 3 * 60 * 1000);
  assert.ok((await authModule.requireUser()) !== null);
  assert.strictEqual(sessionUpdateManyCalls, 0, '<5m elapsed must still skip lastActiveAt update');

  // Simulate 6 minutes elapsed (>= 5 min throttle)
  const sixMinsAgo = new Date(Date.now() - 6 * 60 * 1000);
  sess1.lastActiveAt = sixMinsAgo;
  assert.ok((await authModule.requireUser()) !== null);
  assert.strictEqual(sessionUpdateManyCalls, 1, '>=5m elapsed must conditionally update lastActiveAt');
  assert.ok(sess1.lastActiveAt.getTime() > sixMinsAgo.getTime(), 'lastActiveAt must advance');
  assert.strictEqual(sess1.expiresAt.getTime(), originalExpiresAtMs, 'Fixed expiresAt must NOT slide with activity');

  // Subsequent immediate call does not write again
  assert.ok((await authModule.requireUser()) !== null);
  assert.strictEqual(sessionUpdateManyCalls, 1, 'Immediate follow-up call must remain throttled');
  console.log('[PASS] Tests 8-10: Valid session authenticates, fixed expiry does not slide, lastActiveAt throttled >= 5m');

  // -------------------------------------------------------------------------
  // 11: Missing, malformed, unknown and expired tokens rejected
  // -------------------------------------------------------------------------
  currentCookieToken = undefined;
  assert.strictEqual(await authModule.requireUser(), null, 'Missing cookie must fail');

  for (const badToken of ['', 'short', 'legacy.signed.token', 'bad token with spaces!!', 'a'.repeat(129)]) {
    currentCookieToken = badToken;
    assert.strictEqual(await authModule.requireUser(), null, `Malformed token (${badToken}) must fail`);
  }

  currentCookieToken = crypto.randomBytes(32).toString('base64url');
  assert.strictEqual(await authModule.requireUser(), null, 'Unknown token must fail');

  // Expired session
  const prevExp = sess1.expiresAt;
  sess1.expiresAt = new Date(Date.now() - 1000);
  currentCookieToken = rawToken1;
  assert.strictEqual(await authModule.requireUser(), null, 'Expired session must fail');
  sess1.expiresAt = prevExp;
  console.log('[PASS] Test 11: Missing, malformed, unknown, and expired tokens rejected');

  // -------------------------------------------------------------------------
  // 12: Session-version mismatch rejected
  // -------------------------------------------------------------------------
  customerUser.sessionVersion = 2;
  assert.strictEqual(await authModule.requireUser(), null, 'sessionVersion mismatch must be rejected');
  customerUser.sessionVersion = 1;
  assert.ok((await authModule.requireUser()) !== null, 'Matching sessionVersion must authenticate');
  console.log('[PASS] Test 12: Session-version mismatch rejected');

  // -------------------------------------------------------------------------
  // 13 & 14: Inactive, deletion-requested, anonymized, and unverified accounts rejected
  // -------------------------------------------------------------------------
  // Inactive account
  customerUser.isActive = false;
  assert.strictEqual(await authModule.requireUser(), null, 'Inactive account session must fail');
  const inactiveSignIn = await signinRoute.POST(
    createMockRequest({ email: customerUser.email, customerId: customerUser.customerId, password: testPassword })
  );
  assert.strictEqual(inactiveSignIn.status, 403);
  customerUser.isActive = true;

  // Deletion requested
  customerUser.deletionRequestedAt = new Date();
  assert.strictEqual(await authModule.requireUser(), null, 'deletionRequestedAt account session must fail');
  const delSignIn = await signinRoute.POST(
    createMockRequest({ email: customerUser.email, customerId: customerUser.customerId, password: testPassword })
  );
  assert.strictEqual(delSignIn.status, 403);
  customerUser.deletionRequestedAt = null;

  // Anonymized account
  customerUser.anonymizedAt = new Date();
  assert.strictEqual(await authModule.requireUser(), null, 'anonymizedAt account session must fail');
  const anonSignIn = await signinRoute.POST(
    createMockRequest({ email: customerUser.email, customerId: customerUser.customerId, password: testPassword })
  );
  assert.strictEqual(anonSignIn.status, 403);
  customerUser.anonymizedAt = null;

  // Unverified CUSTOMER
  const { rawToken: unverToken } = await authModule.createUserSession({
    id: unverifiedCustomer.id,
    role: 'CUSTOMER',
    sessionVersion: 1,
  });
  currentCookieToken = unverToken;
  assert.strictEqual(await authModule.requireUser(), null, 'Unverified CUSTOMER session must fail');
  const unverSignIn = await signinRoute.POST(
    createMockRequest({ email: unverifiedCustomer.email, customerId: unverifiedCustomer.customerId, password: testPassword })
  );
  assert.strictEqual(unverSignIn.status, 403);
  console.log('[PASS] Tests 13 & 14: Inactive, deletionRequestedAt, anonymizedAt, and unverified accounts rejected');

  // -------------------------------------------------------------------------
  // 15: Role restrictions preserved
  // -------------------------------------------------------------------------
  const fdCookie = [...mockSessions.values()].find((s) => s.userId === frontDeskUser.id);
  const { rawToken: fdFreshToken } = await authModule.createUserSession({
    id: frontDeskUser.id,
    role: 'FRONT_DESK',
    sessionVersion: frontDeskUser.sessionVersion,
  });
  assert.ok(fdCookie);
  currentCookieToken = fdFreshToken;
  assert.ok((await authModule.requireUser(['FRONT_DESK', 'MANAGER'])) !== null);
  assert.strictEqual(await authModule.requireUser(['MANAGER']), null, 'FRONT_DESK denied MANAGER-only');
  assert.strictEqual(await authModule.requireUser(['CUSTOMER']), null, 'FRONT_DESK denied CUSTOMER-only');
  console.log('[PASS] Test 15: Role restrictions preserved');

  // -------------------------------------------------------------------------
  // 16 & 17: Single-device logout deletes ONLY current session & leaves sibling sessions intact
  // -------------------------------------------------------------------------
  const versionBeforeLogout = customerUser.sessionVersion;
  currentCookieToken = rawToken1;
  const signOutRes = await signoutRoute.POST();
  assert.strictEqual(signOutRes.status, 200);
  const clearedCookie = signOutRes.cookies._cookies.get('goodpets_session');
  assert.strictEqual(clearedCookie.val, '');
  assert.strictEqual(clearedCookie.opts.maxAge, 0, 'Sign-out must expire cookie via maxAge: 0');
  assert.strictEqual(customerUser.sessionVersion, versionBeforeLogout, 'Single-device sign-out must NOT increment User.sessionVersion');

  // Session 1 is gone; Session 2 for the same customer remains valid
  assert.strictEqual(await authModule.requireUser(), null, 'Logged-out session must no longer authenticate');
  currentCookieToken = rawToken2;
  const siblingAuth = await authModule.requireUser();
  assert.ok(siblingAuth !== null && siblingAuth.id === customerUser.id, 'Sibling session for same user must remain valid');

  // Sign-out also succeeds and clears cookie for expired or unknown tokens
  currentCookieToken = crypto.randomBytes(32).toString('base64url');
  const unknownSignOutRes = await signoutRoute.POST();
  assert.strictEqual(unknownSignOutRes.status, 200);
  assert.strictEqual(unknownSignOutRes.cookies._cookies.get('goodpets_session').opts.maxAge, 0);
  console.log('[PASS] Tests 16 & 17: Single-device logout deletes only current session, keeps sibling sessions valid, does not bump sessionVersion');

  // -------------------------------------------------------------------------
  // 18: Global revocation increments sessionVersion & deletes all sessions for user
  // -------------------------------------------------------------------------
  await authModule.createUserSession({
    id: customerUser.id,
    role: 'CUSTOMER',
    sessionVersion: customerUser.sessionVersion,
  });
  const countBeforeGlobal = [...mockSessions.values()].filter((s) => s.userId === customerUser.id).length;
  assert.ok(countBeforeGlobal >= 2);
  const otherUserSessionsBefore = [...mockSessions.values()].filter((s) => s.userId !== customerUser.id).length;
  assert.ok(otherUserSessionsBefore >= 1);

  await authModule.revokeAllUserSessions(customerUser.id);
  assert.strictEqual(customerUser.sessionVersion, versionBeforeLogout + 1, 'Global revocation must increment sessionVersion');
  const customerSessionsAfter = [...mockSessions.values()].filter((s) => s.userId === customerUser.id).length;
  assert.strictEqual(customerSessionsAfter, 0, 'Global revocation must delete all user sessions');
  const otherUserSessionsAfter = [...mockSessions.values()].filter((s) => s.userId !== customerUser.id).length;
  assert.strictEqual(otherUserSessionsAfter, otherUserSessionsBefore, 'Other users sessions must remain untouched');

  // Passing an existing transaction `tx` works identically
  await authModule.createUserSession({
    id: customerUser.id,
    role: 'CUSTOMER',
    sessionVersion: customerUser.sessionVersion,
  });
  await mockPrisma.$transaction(async (tx) => {
    await authModule.revokeAllUserSessions(customerUser.id, tx);
  });
  assert.strictEqual(customerUser.sessionVersion, versionBeforeLogout + 2);
  assert.strictEqual([...mockSessions.values()].filter((s) => s.userId === customerUser.id).length, 0);
  console.log('[PASS] Test 18: Global revocation increments sessionVersion and deletes all user sessions (standalone & tx)');

  console.log('\n=== ALL 18 STEP 5B SESSION SECURITY TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
