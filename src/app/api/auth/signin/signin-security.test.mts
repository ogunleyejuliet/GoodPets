import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';
import { mock } from 'node:test';
import { hash } from '@node-rs/argon2';

const repoRoot = new URL('../../../../..', import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return nextResolve('next/server.js', context);
    }
    if (specifier.startsWith('@/')) {
      return nextResolve(
        new URL(`./src/${specifier.slice(2)}.ts`, repoRoot).href,
        context
      );
    }
    return nextResolve(specifier, context);
  },
});

interface SignInUser {
  id: string;
  customerId: string | null;
  email: string;
  name: string | null;
  passwordHash: string | null;
  role: 'CUSTOMER' | 'FRONT_DESK' | 'MANAGER';
  isActive: boolean;
  deletionRequestedAt: Date | null;
  scheduledPurgeAt: Date | null;
  anonymizedAt: Date | null;
  sessionVersion: number;
  emailVerified: Date | null;
}

let userRecord: SignInUser | null = null;
let reserveError: Error | null = null;
const sessionCalls: Array<{ id: string; role: string; sessionVersion: number }> = [];
const decrementCalls: Array<Array<{ key: string; windowStart: Date }>> = [];
const reserveCalls: Array<Array<{ key: string; limit: number; windowSeconds: number }>> = [];

class RateLimitClientIpError extends Error {}
class RateLimitExceededError extends Error {
  retryAfterSeconds = 60;
}
class RateLimitConfigError extends Error {}
class RateLimitUnavailableError extends Error {}
class ReservedRateLimit {}

const prismaMock = {
  user: {
    findUnique: async ({ where }: { where: { email: string } }) => {
      if (!userRecord || userRecord.email !== where.email) return null;
      return userRecord;
    },
  },
};

const authMock = {
  createUserSession: async (user: { id: string; role: string; sessionVersion: number }) => {
    sessionCalls.push(user);
    return {
      rawToken: 'test-session-token',
      maxAgeSeconds: user.role === 'CUSTOMER' ? 30 * 24 * 60 * 60 : 8 * 60 * 60,
    };
  },
  getSessionCookieOptions: (maxAgeSeconds = 0) => ({
    name: 'goodpets_session',
    httpOnly: true,
    secure: false,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  }),
};

const rateLimitMock = {
  getClientIp: () => '203.0.113.10',
  deriveRateLimitKey: (purpose: string, value: string) => `${purpose}:${value}`,
  reserveRateLimits: async (rules: Array<{ key: string; limit: number; windowSeconds: number }>) => {
    reserveCalls.push(rules);
    if (reserveError) throw reserveError;
    return rules.map((rule) => ({ key: rule.key, windowStart: new Date('2026-01-01T00:00:00Z') }));
  },
  decrementRateLimits: async (reservations: Array<{ key: string; windowStart: Date }>) => {
    decrementCalls.push(reservations);
  },
  redactKeyForLog: (key: string) => key,
  RateLimitClientIpError,
  RateLimitExceededError,
  RateLimitConfigError,
  RateLimitUnavailableError,
  ReservedRateLimit,
};

mock.module(new URL('./src/lib/prisma.ts', repoRoot).href, {
  exports: { default: prismaMock },
});
mock.module(new URL('./src/lib/auth.ts', repoRoot).href, {
  exports: authMock,
});
mock.module(new URL('./src/lib/rate-limit.ts', repoRoot).href, {
  exports: rateLimitMock,
});

const { POST } = await import('./route.ts');

const customerPassword = 'CorrectHorse1!';
const staffPassword = 'StaffHorse1!';
const passwordHashOptions = {
  memoryCost: 19456,
  timeCost: 2,
  outputLen: 32,
  parallelism: 1,
};

const customerHash = await hash(customerPassword, passwordHashOptions);
const staffHash = await hash(staffPassword, passwordHashOptions);

function customer(overrides: Partial<SignInUser> = {}): SignInUser {
  return {
    id: 'customer-1',
    customerId: '1234',
    email: 'customer@example.com',
    name: 'Customer One',
    passwordHash: customerHash,
    role: 'CUSTOMER',
    isActive: true,
    deletionRequestedAt: null,
    scheduledPurgeAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    emailVerified: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function staff(role: 'FRONT_DESK' | 'MANAGER'): SignInUser {
  return {
    id: `${role.toLowerCase()}-1`,
    customerId: null,
    email: `${role.toLowerCase()}@example.com`,
    name: 'Staff One',
    passwordHash: staffHash,
    role,
    isActive: true,
    deletionRequestedAt: null,
    scheduledPurgeAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    emailVerified: null,
  };
}

function request(body: Record<string, unknown>) {
  return {
    json: async () => body,
    headers: new Headers(),
  } as never;
}

function hasSessionCookie(response: Response): boolean {
  return (response.headers.get('set-cookie') || '').includes('goodpets_session=');
}

beforeEach(() => {
  userRecord = null;
  reserveError = null;
  sessionCalls.length = 0;
  decrementCalls.length = 0;
  reserveCalls.length = 0;
});

test('valid CUSTOMER credentials succeed and create a session', async () => {
  userRecord = customer();

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '1234', password: customerPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.user.role, 'CUSTOMER');
  assert.equal(sessionCalls.length, 1);
  assert.equal(sessionCalls[0].role, 'CUSTOMER');
  assert.equal(hasSessionCookie(response), true);
  assert.equal(decrementCalls.length, 1);
});

test('invalid CUSTOMER password fails without creating a session', async () => {
  userRecord = customer();

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '1234', password: 'WrongHorse1!' })
  );
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.success, false);
  assert.equal(body.error, 'Invalid Customer ID or password.');
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
});

test('incorrect Customer ID fails without creating a session', async () => {
  userRecord = customer();

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '9999', password: customerPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.error, 'Invalid Customer ID or password.');
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
});

test('unverified CUSTOMER remains restricted', async () => {
  userRecord = customer({ emailVerified: null });

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '1234', password: customerPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.code, 'EMAIL_NOT_VERIFIED');
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
});

test('deactivated CUSTOMER remains restricted', async () => {
  userRecord = customer({ isActive: false });

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '1234', password: customerPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.error, 'Account is deactivated. Please contact support.');
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
});

test('CUSTOMER scheduled for deletion remains restricted', async () => {
  userRecord = customer({
    deletionRequestedAt: new Date('2026-01-02T00:00:00Z'),
    scheduledPurgeAt: new Date('2099-02-01T00:00:00Z'),
  });

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '1234', password: customerPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.code, 'ACCOUNT_PENDING_DELETION');
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
});

for (const role of ['FRONT_DESK', 'MANAGER'] as const) {
  test(`${role} with valid credentials is rejected without a session`, async () => {
    const account = staff(role);
    userRecord = account;

    const response = await POST(
      request({ email: account.email, customerId: '1234', password: staffPassword })
    );
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.deepEqual(body, {
      success: false,
      error: 'Invalid Customer ID or password.',
    });
    assert.equal(JSON.stringify(body).includes(role), false);
    assert.equal(JSON.stringify(body).includes('Staff One'), false);
    assert.equal(sessionCalls.length, 0);
    assert.equal(hasSessionCookie(response), false);
    assert.equal(decrementCalls.length, 0);
  });
}

test('staff cannot bypass role enforcement with a valid-format Customer ID', async () => {
  const account = staff('FRONT_DESK');
  userRecord = account;

  const response = await POST(
    request({ email: account.email, customerId: '1234', password: staffPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.deepEqual(body, {
    success: false,
    error: 'Invalid Customer ID or password.',
  });
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
});

test('existing sign-in rate limiting remains active', async () => {
  userRecord = customer();
  reserveError = new RateLimitExceededError('Rate limit exceeded.');

  const response = await POST(
    request({ email: 'customer@example.com', customerId: '1234', password: customerPassword })
  );
  const body = await response.json();

  assert.equal(response.status, 429);
  assert.equal(body.success, false);
  assert.equal(sessionCalls.length, 0);
  assert.equal(hasSessionCookie(response), false);
  assert.equal(reserveCalls.length, 1);
});
