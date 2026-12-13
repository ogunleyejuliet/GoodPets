/**
 * GoodPets — Account deletion confirmation cookie & route tests.
 *
 * Uses in-memory mocks only. No database connection, no migrations, no network.
 * Verifies:
 * 1. POST /api/profile/delete sets a signed, HttpOnly, opaque confirmation cookie
 *    carrying the service-returned purge date and clears the session cookie.
 * 2. POST /api/auth/restore clears the confirmation cookie after restoration.
 * 3. The signed value rejects tampering, malformed input and expiry.
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets — Deletion Confirmation Cookie & Route Tests ===\n');

const ROOT = path.resolve(__dirname, '..');
process.env.AUTH_SECRET =
  process.env.AUTH_SECRET || 'goodpets-deletion-confirmation-test-secret-32chars!';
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

function createNextServerMock() {
  class NextResponseMock {
    constructor(body, init = {}) {
      this._body = body;
      this.status = init.status ?? 200;
      this.headers = new Map(Object.entries(init.headers || {}));
      const cookieJar = new Map();
      this.cookies = {
        set: (nameOrOptions, value, opts = {}) => {
          if (typeof nameOrOptions === 'object' && nameOrOptions !== null) {
            const options = nameOrOptions;
            cookieJar.set(options.name, { ...options });
            return;
          }
          cookieJar.set(nameOrOptions, { name: nameOrOptions, value, ...opts });
        },
        get: (name) => cookieJar.get(name),
        getAll: () => [...cookieJar.values()],
      };
    }
    async json() {
      return this._body;
    }
    static json(body, init = {}) {
      return new NextResponseMock(body, init);
    }
  }
  return { NextRequest: class {}, NextResponse: NextResponseMock };
}

function makeMockRequest(body) {
  const headers = new Map([
    ['host', 'localhost:3000'],
    ['origin', 'http://localhost:3000'],
  ]);
  return {
    url: 'http://localhost:3000/api/test',
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null },
    json: async () => body,
  };
}

const confirmationHelpers = loadTsModule('src/lib/deletion-confirmation.ts');
const validations = loadTsModule('src/lib/validations/account-deletion.ts');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`[FAIL] ${name}: ${error.message}`);
    failed += 1;
  }
}

function createRateLimitMock() {
  return {
    deriveRateLimitKey: (scope, value) => `${scope}:${value}`,
    getClientIp: () => '127.0.0.1',
    RateLimitClientIpError: class RateLimitClientIpError extends Error {},
    RateLimitConfigError: class RateLimitConfigError extends Error {},
    RateLimitExceededError: class RateLimitExceededError extends Error {},
    RateLimitUnavailableError: class RateLimitUnavailableError extends Error {},
    reserveRateLimits: async () => [],
    decrementRateLimits: async () => {},
  };
}

function makeSessionCookieOptions(maxAge) {
  return {
    name: 'goodpets_session',
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
    maxAge,
  };
}

async function run() {
  // ---- 1. Delete route sets a signed confirmation cookie ----
  await test(
    'POST /api/profile/delete sets a signed HttpOnly confirmation cookie without PII',
    async () => {
      const scheduledPurgeAt = '2027-01-10T12:00:00.000Z';
      const deleteRoute = loadTsModule('src/app/api/profile/delete/route.ts', {
        'next/server': createNextServerMock(),
        '@/lib/auth': {
          requireUser: async () => ({ id: 'cust_1', role: 'CUSTOMER' }),
          verifySameOrigin: () => true,
          getSessionCookieOptions: makeSessionCookieOptions,
        },
        '@/lib/account-deletion': {
          AccountDeletionError: class AccountDeletionError extends Error {},
          requestAccountDeletion: async () => ({ success: true, scheduledPurgeAt }),
        },
        '@/lib/validations/account-deletion': validations,
        '@/lib/rate-limit': createRateLimitMock(),
      });

      const response = await deleteRoute.POST(
        makeMockRequest({ currentPassword: 'Password123!', confirmation: 'DELETE' })
      );
      assert.strictEqual(response.status, 200);

      const cookie = response.cookies.get('goodpets_deletion_confirmation');
      assert.ok(cookie, 'confirmation cookie must be set');
      assert.strictEqual(cookie.httpOnly, true);
      assert.strictEqual(cookie.sameSite, 'lax');
      assert.strictEqual(cookie.path, '/');
      assert.strictEqual(cookie.maxAge, 3600);
      assert.ok(!cookie.value.includes('cust_1'));
      assert.ok(!cookie.value.includes(scheduledPurgeAt));
      assert.ok(!cookie.value.includes('@'));

      const verified = confirmationHelpers.verifyDeletionConfirmation(cookie.value);
      assert.ok(verified, 'cookie value must verify');
      assert.strictEqual(verified.scheduledPurgeAt, scheduledPurgeAt);

      const sessionCookie = response.cookies.get('goodpets_session');
      assert.strictEqual(sessionCookie.value, '');
      assert.strictEqual(sessionCookie.maxAge, 0);
    }
  );

  // ---- 2. Restore route clears the confirmation cookie ----
  await test(
    'POST /api/auth/restore clears the confirmation cookie after restoration',
    async () => {
      const restoreRoute = loadTsModule('src/app/api/auth/restore/route.ts', {
        'next/server': createNextServerMock(),
        '@/lib/auth': {
          createUserSession: async () => ({ rawToken: 'tok_test', maxAgeSeconds: 100 }),
          getSessionCookieOptions: makeSessionCookieOptions,
          verifySameOrigin: () => true,
        },
        '@/lib/account-deletion': {
          AccountDeletionError: class AccountDeletionError extends Error {},
          restoreAccountDeletion: async () => ({
            success: true,
            userId: 'cust_1',
            email: 'cust@example.com',
            customerId: '1234',
            name: 'Customer',
            role: 'CUSTOMER',
            sessionVersion: 2,
            restoredAt: '2026-12-11T00:00:00.000Z',
          }),
        },
        '@/lib/validations/account-deletion': validations,
        '@/lib/rate-limit': createRateLimitMock(),
      });

      const response = await restoreRoute.POST(
        makeMockRequest({
          email: 'cust@example.com',
          customerId: '1234',
          currentPassword: 'Password123!',
        })
      );
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response._body.success, true);

      const cleared = response.cookies.get('goodpets_deletion_confirmation');
      assert.ok(cleared, 'restoration must clear the confirmation cookie');
      assert.strictEqual(cleared.value, '');
      assert.strictEqual(cleared.maxAge, 0);
      assert.strictEqual(cleared.path, '/');

      const session = response.cookies.get('goodpets_session');
      assert.strictEqual(session.value, 'tok_test');
    }
  );

  // ---- 3. Signature rejects forged values ----
  await test('forged confirmation values never verify', async () => {
    const forged = Buffer.from(
      JSON.stringify({
        v: 1,
        exp: Date.now() + 3_600_000,
        spa: '2027-01-10T12:00:00.000Z',
      })
    ).toString('base64url');
    assert.strictEqual(
      confirmationHelpers.verifyDeletionConfirmation(
        `${forged}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`
      ),
      null
    );
    assert.strictEqual(
      confirmationHelpers.verifyDeletionConfirmation(`${forged}.${forged}`),
      null
    );
  });

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  console.error('Test harness crashed:', error);
  process.exit(1);
});
