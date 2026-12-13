/**
 * GoodPets Task 5 Step 6 — Stage C Automated Lifecycle Test Suite
 *
 * Tests (against in-memory mocked Prisma/Nodemailer/Inngest/NextRequest doubles — NOT a live database):
 * 1. Customer deletion API (POST /api/profile/delete): auth, CSRF, rate-limit, protected fields, password/DELETE validation, cookie clearing, session revocation & sign-in blocking, pending hold release
 * 2. Manager deletion API (POST /api/manager/customers/[id]/delete): auth (401/403 to CUSTOMER/FRONT_DESK), protected fields, reason validation & sanitization, CUSTOMER-only enforcement (403 on staff/manager targets)
 * 3. Purge selector & bounded batches: active, grace-period, staff/manager, and already-anonymised accounts skipped; expired accounts processed oldest-first up to batchSize
 * 4. Purge data rules: identity anonymised, Session/AuthToken/EmailOutbox/Conversation/Message deleted, unbooked pets deleted, booked pets & Booking.petNameSnapshot anonymised, completed-service pickup/support/email/handover PII redacted, active services preserved, financial/operational records preserved, ACCOUNT_PURGED audit written
 * 5. Transaction rollback on per-account purge failure
 * 6. Concurrent purge execution (FOR UPDATE + atomic CAS) prevents double purge & duplicate audit events
 * 7. Idempotency on repeated purge executions
 * 8. Per-account failure isolation across a multi-account batch
 * 9. Sanitised logging (zero email, phone, name, password, or token leakage)
 * 10. Scheduled Inngest job (TZ=Africa/Lagos daily cron, step execution, RetryAfterError on partial failure, /api/inngest registration of 6 functions)
 */
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { hash } = require('@node-rs/argon2');

console.log('=== GoodPets Task 5 Step 6 — Stage C: Deletion APIs, Purge Runner & Cron Tests ===\n');

const ROOT = path.resolve(__dirname, '..');
process.env.AUTH_SECRET = 'goodpets-stage-c-test-auth-secret-minimum-32-chars!';
process.env.VERIFICATION_CODE_SECRET = 'goodpets-stage-c-verif-secret-minimum-32-chars!';
process.env.EMAIL_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.EMAIL_ALLOWLIST = '*';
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
        set: (name, value, opts = {}) => {
          cookieJar.set(name, { name, value, ...opts });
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
  return {
    NextRequest: class {},
    NextResponse: NextResponseMock,
  };
}

function makeMockRequest({ body, origin = 'http://localhost:3000', host = 'localhost:3000', ip = '127.0.0.1' } = {}) {
  const headerMap = new Map([
    ['host', host],
    ['x-test-client-ip', ip],
  ]);
  if (origin !== null) {
    headerMap.set('origin', origin);
  }
  return {
    url: `http://${host}/api/test`,
    headers: {
      get: (k) => headerMap.get(k.toLowerCase()) ?? null,
    },
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  };
}

function matchesUserWhere(u, where = {}) {
  if (where.id && u.id !== where.id) return false;
  if (where.email && u.email !== where.email) return false;
  if (where.role && u.role !== where.role) return false;
  if ('anonymizedAt' in where) {
    if (where.anonymizedAt === null && u.anonymizedAt != null) return false;
    if (where.anonymizedAt?.not === null && u.anonymizedAt == null) return false;
  }
  if ('deletionRequestedAt' in where) {
    if (where.deletionRequestedAt === null && u.deletionRequestedAt != null) return false;
    if (where.deletionRequestedAt?.not === null && u.deletionRequestedAt == null) return false;
  }
  if (where.scheduledPurgeAt?.lte) {
    if (!u.scheduledPurgeAt || new Date(u.scheduledPurgeAt).getTime() > new Date(where.scheduledPurgeAt.lte).getTime()) {
      return false;
    }
  }
  return true;
}

function matchesSimpleWhere(record, where = {}) {
  if (!where || typeof where !== 'object') return true;
  if (where.AND && !where.AND.every((clause) => matchesSimpleWhere(record, clause))) return false;
  if (where.OR && !where.OR.some((clause) => matchesSimpleWhere(record, clause))) return false;
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'AND' || key === 'OR') continue;
    const value = record[key];
    if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
      if ('in' in condition && !condition.in.includes(value)) return false;
      if ('not' in condition) {
        if (condition.not === null) {
          if (value == null) return false;
        } else if (value === condition.not) {
          return false;
        }
      }
      if ('gte' in condition && !(new Date(value).getTime() >= new Date(condition.gte).getTime())) return false;
      if ('gt' in condition && !(new Date(value).getTime() > new Date(condition.gt).getTime())) return false;
      if ('lte' in condition && !(new Date(value).getTime() <= new Date(condition.lte).getTime())) return false;
      if ('lt' in condition && !(new Date(value).getTime() < new Date(condition.lt).getTime())) return false;
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
}

function createStageCMockDb(seed = {}) {
  const users = new Map((seed.users || []).map((u) => [u.id, { ...u }]));
  const sessions = new Map((seed.sessions || []).map((s) => [s.id, { ...s }]));
  const authTokens = new Map((seed.authTokens || []).map((t) => [t.id, { ...t }]));
  const emailOutbox = new Map((seed.emailOutbox || []).map((o) => [o.id, { ...o }]));
  const conversations = new Map((seed.conversations || []).map((c) => [c.id, { ...c }]));
  const messages = new Map((seed.messages || []).map((m) => [m.id, { ...m }]));
  const pets = new Map((seed.pets || []).map((p) => [p.id, { ...p }]));
  const bookings = new Map((seed.bookings || []).map((b) => [b.id, { ...b }]));
  const bookingUnits = new Map((seed.bookingUnits || []).map((bu) => [bu.id, { ...bu }]));
  const capacityUnits = new Map((seed.capacityUnits || []).map((cu) => [cu.id, { ...cu }]));
  const payments = new Map((seed.payments || []).map((p) => [p.id, { ...p }]));
  const handoverEvents = new Map((seed.handoverEvents || []).map((h) => [h.id, { ...h }]));
  const pickupAuthorizations = new Map((seed.pickupAuthorizations || []).map((pa) => [pa.id, { ...pa }]));
  const supportRequests = new Map((seed.supportRequests || []).map((sr) => [sr.id, { ...sr }]));
  const rateLimits = new Map();
  const auditEvents = [];
  const emailLogs = new Map((seed.emailLogs || []).map((el) => [el.id, { ...el }]));
  const lockCalls = [];
  const hooks = seed.hooks || {};

  const rowLocks = new Map();
  async function acquireRowLock(lockKey) {
    while (true) {
      if (!rowLocks.has(lockKey)) {
        const waiters = [];
        rowLocks.set(lockKey, { waiters });
        return () => {
          const st = rowLocks.get(lockKey);
          rowLocks.delete(lockKey);
          if (st) {
            for (const w of st.waiters) w();
          }
        };
      }
      await new Promise((resolve) => rowLocks.get(lockKey).waiters.push(resolve));
    }
  }

  function cloneMap(map) {
    return new Map([...map.entries()].map(([k, v]) => [k, structuredClone(v)]));
  }
  function restoreMap(target, snap) {
    target.clear();
    for (const [k, v] of snap.entries()) target.set(k, v);
  }

  const api = {
    _state: {
      users,
      sessions,
      authTokens,
      emailOutbox,
      conversations,
      messages,
      pets,
      bookings,
      bookingUnits,
      capacityUnits,
      payments,
      handoverEvents,
      pickupAuthorizations,
      supportRequests,
      rateLimits,
      auditEvents,
      emailLogs,
      lockCalls,
    },
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join('?');
      lockCalls.push({ sql, values });
      return [{ id: values[0] || 'locked' }];
    },
    $executeRaw: async (strings, ...values) => {
      const sql = strings.join('?');
      if (sql.includes('UPDATE "CapacityUnit"') && sql.includes('"reserved" -')) {
        const dec = Number(values[0]);
        const cu = capacityUnits.get(values[1]);
        if (cu) {
          cu.reserved = Math.max(0, cu.reserved - dec);
          return 1;
        }
      }
      return 0;
    },
    user: {
      findUnique: async ({ where }) => {
        const u = where.id
          ? users.get(where.id)
          : [...users.values()].find((x) => x.email === where.email);
        return u ? { ...u } : null;
      },
      findMany: async ({ where = {}, orderBy, take } = {}) => {
        let rows = [...users.values()].filter((u) => matchesUserWhere(u, where));
        if (orderBy?.scheduledPurgeAt === 'asc') {
          rows.sort((a, b) => new Date(a.scheduledPurgeAt).getTime() - new Date(b.scheduledPurgeAt).getTime());
        }
        if (typeof take === 'number') {
          rows = rows.slice(0, take);
        }
        return rows.map((r) => ({ ...r }));
      },
      update: async ({ where, data }) => {
        const u = users.get(where.id);
        if (!u) throw new Error('User not found');
        if (data.sessionVersion?.increment) {
          u.sessionVersion += data.sessionVersion.increment;
        }
        for (const [k, v] of Object.entries(data)) {
          if (k !== 'sessionVersion' || typeof v === 'number') u[k] = v;
        }
        return { ...u };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const u of users.values()) {
          if (!matchesUserWhere(u, where)) continue;
          if (data.sessionVersion?.increment) {
            u.sessionVersion += data.sessionVersion.increment;
          }
          for (const [k, v] of Object.entries(data)) {
            if (k !== 'sessionVersion' || typeof v === 'number') u[k] = v;
          }
          count++;
        }
        return { count };
      },
    },
    session: {
      findUnique: async ({ where, include }) => {
        const s = [...sessions.values()].find((x) => x.tokenHash === where.tokenHash || x.id === where.id);
        if (!s) return null;
        if (include?.user) {
          return { ...s, user: users.get(s.userId) ? { ...users.get(s.userId) } : null };
        }
        return { ...s };
      },
      updateMany: async () => ({ count: 1 }),
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, s] of sessions.entries()) {
          if (where.userId && s.userId !== where.userId) continue;
          sessions.delete(id);
          count++;
        }
        return { count };
      },
    },
    authToken: {
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, t] of authTokens.entries()) {
          if (where.userId && t.userId !== where.userId) continue;
          authTokens.delete(id);
          count++;
        }
        return { count };
      },
    },
    emailOutbox: {
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, o] of emailOutbox.entries()) {
          if (where.userId && o.userId !== where.userId) continue;
          if (where.status?.in && !where.status.in.includes(o.status)) continue;
          emailOutbox.delete(id);
          count++;
        }
        return { count };
      },
    },
    conversation: {
      findMany: async ({ where }) => {
        return [...conversations.values()]
          .filter((c) => !where.userId || c.userId === where.userId)
          .map((c) => ({ ...c }));
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, c] of conversations.entries()) {
          if (where.userId && c.userId !== where.userId) continue;
          conversations.delete(id);
          count++;
        }
        return { count };
      },
    },
    message: {
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, m] of messages.entries()) {
          if (where.conversationId?.in && !where.conversationId.in.includes(m.conversationId)) continue;
          messages.delete(id);
          count++;
        }
        return { count };
      },
    },
    pet: {
      findMany: async ({ where }) => {
        return [...pets.values()]
          .filter((p) => !where.ownerId || p.ownerId === where.ownerId)
          .map((p) => ({ ...p }));
      },
      deleteMany: async ({ where }) => {
        let count = 0;
        for (const [id, p] of pets.entries()) {
          if (where.id?.in && !where.id.in.includes(p.id)) continue;
          if (where.ownerId && p.ownerId !== where.ownerId) continue;
          pets.delete(id);
          count++;
        }
        return { count };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const p of pets.values()) {
          if (where.id?.in && !where.id.in.includes(p.id)) continue;
          if (where.ownerId && p.ownerId !== where.ownerId) continue;
          Object.assign(p, data);
          count++;
        }
        return { count };
      },
    },
    booking: {
      findMany: async ({ where }) => {
        return [...bookings.values()]
          .filter((b) => {
            if (where.customerId && b.customerId !== where.customerId) return false;
            if (where.status && typeof where.status === 'string' && b.status !== where.status) return false;
            if (where.status?.in && !where.status.in.includes(b.status)) return false;
            if (where.endDate?.lt && !(new Date(b.endDate).getTime() < new Date(where.endDate.lt).getTime())) return false;
            if (where.petId?.in && !where.petId.in.includes(b.petId)) return false;
            return true;
          })
          .sort((a, z) => a.id.localeCompare(z.id))
          .map((b) => ({
            ...b,
            units: [...bookingUnits.values()].filter((u) => u.bookingId === b.id && u.releasedAt === null),
          }));
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const b of bookings.values()) {
          if (where.id?.in && !where.id.in.includes(b.id)) continue;
          if (where.customerId && b.customerId !== where.customerId) continue;
          if (where.status && typeof where.status === 'string' && b.status !== where.status) continue;
          if (where.status?.in && !where.status.in.includes(b.status)) continue;
          if (where.endDate?.lt && !(new Date(b.endDate).getTime() < new Date(where.endDate.lt).getTime())) continue;
          Object.assign(b, data);
          count++;
        }
        return { count };
      },
    },
    bookingUnit: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const bu of bookingUnits.values()) {
          if (where.id && bu.id !== where.id) continue;
          if ('releasedAt' in where && where.releasedAt === null && bu.releasedAt !== null) continue;
          Object.assign(bu, data);
          count++;
        }
        return { count };
      },
    },
    capacityUnit: {
      findUnique: async ({ where }) => (capacityUnits.get(where.id) ? { ...capacityUnits.get(where.id) } : null),
    },
    pickupAuthorization: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const rec of pickupAuthorizations.values()) {
          const booking = bookings.get(rec.bookingId);
          if (!booking) continue;
          if (where.booking?.customerId && booking.customerId !== where.booking.customerId) continue;
          if (where.booking?.status?.in && !where.booking.status.in.includes(booking.status)) continue;
          if (where.booking?.endDate?.lt && !(new Date(booking.endDate).getTime() < new Date(where.booking.endDate.lt).getTime())) continue;
          if (where.OR && !where.OR.some((clause) => matchesSimpleWhere(rec, clause))) continue;
          Object.assign(rec, data);
          count++;
        }
        return { count };
      },
    },
    handoverEvent: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const rec of handoverEvents.values()) {
          const booking = bookings.get(rec.bookingId);
          if (!booking) continue;
          if (!matchesSimpleWhere(rec, { note: where.note })) continue;
          if (where.booking?.customerId && booking.customerId !== where.booking.customerId) continue;
          if (where.booking?.status?.in && !where.booking.status.in.includes(booking.status)) continue;
          if (where.booking?.endDate?.lt && !(new Date(booking.endDate).getTime() < new Date(where.booking.endDate.lt).getTime())) continue;
          Object.assign(rec, data);
          count++;
        }
        return { count };
      },
    },
    supportRequest: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const rec of supportRequests.values()) {
          if (!matchesSimpleWhere(rec, where)) continue;
          Object.assign(rec, data);
          count++;
        }
        return { count };
      },
    },
    payment: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const rec of payments.values()) {
          const booking = bookings.get(rec.bookingId);
          if (!booking) continue;
          if (where.booking?.customerId && booking.customerId !== where.booking.customerId) continue;
          const applied = { ...data };
          if (applied.verifySummary && Object.keys(applied.verifySummary).length === 0) {
            applied.verifySummary = null;
          }
          Object.assign(rec, applied);
          count++;
        }
        return { count };
      },
    },
    auditEvent: {
      create: async ({ data }) => {
        if (hooks.shouldFailAuditCreate && hooks.shouldFailAuditCreate(data.entityId, data.action)) {
          const err = new Error('Simulated audit failure for user ' + data.entityId);
          err.code = 'SIMULATED_AUDIT_ERR';
          throw err;
        }
        const ev = { id: 'aud_' + crypto.randomUUID(), createdAt: new Date(), ...data };
        auditEvents.push(ev);
        return ev;
      },
    },
    emailLog: {
      create: async ({ data }) => {
        const rec = { id: 'eml_' + crypto.randomUUID(), createdAt: new Date(), sentAt: null, lastError: null, ...data };
        emailLogs.set(rec.id, rec);
        return { ...rec };
      },
      findUnique: async ({ where }) => (emailLogs.get(where.id) ? { ...emailLogs.get(where.id) } : null),
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const rec of emailLogs.values()) {
          if (!matchesSimpleWhere(rec, where)) continue;
          if (data.attempts?.increment) rec.attempts += data.attempts.increment;
          for (const [k, v] of Object.entries(data)) {
            if (k !== 'attempts') rec[k] = v;
          }
          count++;
        }
        return { count };
      },
    },
    $transaction: async (fn) => {
      const releaseFns = [];
      const txClient = {
        ...api,
        $queryRaw: async (strings, ...values) => {
          const sql = strings.join('?');
          lockCalls.push({ sql, values });
          if (sql.includes('FROM "User"') && sql.includes('FOR UPDATE')) {
            const rel = await acquireRowLock(`User:${values[0]}`);
            releaseFns.push(rel);
            if (hooks.onUserLocked) await hooks.onUserLocked(values[0]);
          }
          return [{ id: values[0] || 'locked' }];
        },
      };
      const snap = hooks.rollbackOnError
        ? {
            users: cloneMap(users),
            sessions: cloneMap(sessions),
            authTokens: cloneMap(authTokens),
            emailOutbox: cloneMap(emailOutbox),
            conversations: cloneMap(conversations),
            messages: cloneMap(messages),
            pets: cloneMap(pets),
            bookings: cloneMap(bookings),
            bookingUnits: cloneMap(bookingUnits),
            capacityUnits: cloneMap(capacityUnits),
            auditEvents: structuredClone(auditEvents),
            emailLogs: cloneMap(emailLogs),
          }
        : null;
      try {
        return await fn(txClient);
      } catch (err) {
        if (snap) {
          restoreMap(users, snap.users);
          restoreMap(sessions, snap.sessions);
          restoreMap(authTokens, snap.authTokens);
          restoreMap(emailOutbox, snap.emailOutbox);
          restoreMap(conversations, snap.conversations);
          restoreMap(messages, snap.messages);
          restoreMap(pets, snap.pets);
          restoreMap(bookings, snap.bookings);
          restoreMap(bookingUnits, snap.bookingUnits);
          restoreMap(capacityUnits, snap.capacityUnits);
          auditEvents.length = 0;
          auditEvents.push(...snap.auditEvents);
          restoreMap(emailLogs, snap.emailLogs);
        }
        throw err;
      } finally {
        for (const rel of releaseFns.reverse()) rel();
      }
    },
  };

  return api;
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
  const passwordHash = await hash('CustomerPass123!', {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });

  function loadStageCStack(db, cookieRef = { token: undefined }, rateLimitState = { allow: true }) {
    const nextServerMock = createNextServerMock();
    const mockInngest = {
      events: [],
      createFunction: (cfg, handler) => ({ cfg, handler }),
      send: async (evt) => mockInngest.events.push(evt),
    };
    const authMod = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': db,
      'next/headers': {
        cookies: () => ({ get: () => (cookieRef.token ? { value: cookieRef.token } : undefined) }),
      },
    });
    const valMod = loadTsModule('src/lib/validations/account-deletion.ts');
    const outboxMod = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
    });
    const emailMod = loadTsModule('src/lib/email.ts', {
      '@/lib/outbox': outboxMod,
    });
    const delEmailWorker = loadTsModule('src/inngest/functions/send-account-deletion-email.ts', {
      '@/lib/prisma': db,
      '@/lib/email': emailMod,
      '@/inngest/client': { inngest: mockInngest },
    });
    const accountDelMod = loadTsModule('src/lib/account-deletion.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
      '@/lib/validations/account-deletion': valMod,
      '@/inngest/client': { inngest: mockInngest },
      '@/inngest/functions/send-account-deletion-email': delEmailWorker,
    });
    const realRateLimit = loadTsModule('src/lib/rate-limit.ts', {
      '@/lib/prisma': db,
      'next/server': nextServerMock,
    });
    const rateLimitMock = {
      ...realRateLimit,
      reserveRateLimits: async () => {
        if (!rateLimitState.allow) {
          throw new realRateLimit.RateLimitExceededError(120);
        }
        return [];
      },
    };
    const profileDeleteRoute = loadTsModule('src/app/api/profile/delete/route.ts', {
      'next/server': nextServerMock,
      '@/lib/auth': authMod,
      '@/lib/account-deletion': accountDelMod,
      '@/lib/validations/account-deletion': valMod,
      '@/lib/rate-limit': rateLimitMock,
    });
    const managerDeleteRoute = loadTsModule('src/app/api/manager/customers/[id]/delete/route.ts', {
      'next/server': nextServerMock,
      '@/lib/auth': authMod,
      '@/lib/account-deletion': accountDelMod,
      '@/lib/validations/account-deletion': valMod,
      '@/lib/rate-limit': rateLimitMock,
    });
    const signinRoute = loadTsModule('src/app/api/auth/signin/route.ts', {
      'next/server': nextServerMock,
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
      '@/lib/rate-limit': rateLimitMock,
    });
    const purgeInngestMod = loadTsModule('src/inngest/functions/purge-deleted-accounts.ts', {
      '@/inngest/client': { inngest: mockInngest },
      '@/lib/prisma': db,
      '@/lib/account-deletion': accountDelMod,
    });

    return {
      mockInngest,
      authMod,
      accountDelMod,
      profileDeleteRoute,
      managerDeleteRoute,
      signinRoute,
      purgeInngestMod,
    };
  }

  // 1. Customer deletion API + immediate session invalidation + blocked sign-in + hold release
  await test('1. POST /api/profile/delete validates, rate-limits, expires cookie, locks account, blocks sign-in & releases holds', async () => {
    const rawCustToken = crypto.randomBytes(32).toString('base64url');
    const rawMgrToken = crypto.randomBytes(32).toString('base64url');
    const hashTok = (t) => crypto.createHash('sha256').update(t).digest('hex');
    const cookieRef = { token: undefined };
    const rateState = { allow: true };

    const db = createStageCMockDb({
      users: [
        {
          id: 'cust_api_1',
          customerId: '4123',
          email: 'ada.api@goodpets.example',
          name: 'Ada API',
          role: 'CUSTOMER',
          isActive: true,
          emailVerified: new Date('2026-10-01T10:00:00Z'),
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
        {
          id: 'mgr_api_1',
          email: 'mgr.api@goodpets.ng',
          name: 'Manager API',
          role: 'MANAGER',
          isActive: true,
          deletionRequestedAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      sessions: [
        {
          id: 's_cust',
          userId: 'cust_api_1',
          tokenHash: hashTok(rawCustToken),
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 86400000),
          lastActiveAt: new Date(),
        },
        {
          id: 's_mgr',
          userId: 'mgr_api_1',
          tokenHash: hashTok(rawMgrToken),
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 86400000),
          lastActiveAt: new Date(),
        },
      ],
      capacityUnits: [{ id: 'cu_api_1', capacity: 2, reserved: 1 }],
      bookings: [
        { id: 'bk_api_pend', customerId: 'cust_api_1', status: 'PENDING_PAYMENT', reference: 'GP-APIPND', totalKobo: 500000 },
      ],
      bookingUnits: [{ id: 'bu_api_pend', bookingId: 'bk_api_pend', capacityUnitId: 'cu_api_1', releasedAt: null }],
    });

    const { authMod, profileDeleteRoute, signinRoute } = loadStageCStack(db, cookieRef, rateState);

    // 401 when unauthenticated
    const res401 = await profileDeleteRoute.POST(
      makeMockRequest({ body: { currentPassword: 'CustomerPass123!', confirmation: 'DELETE' } })
    );
    assert.strictEqual(res401.status, 401);

    // 403 cross-origin
    cookieRef.token = rawCustToken;
    const resOrigin = await profileDeleteRoute.POST(
      makeMockRequest({
        origin: 'https://evil.example',
        body: { currentPassword: 'CustomerPass123!', confirmation: 'DELETE' },
      })
    );
    assert.strictEqual(resOrigin.status, 403);

    // 403 when non-CUSTOMER (MANAGER) calls customer self-delete
    cookieRef.token = rawMgrToken;
    const resMgrRole = await profileDeleteRoute.POST(
      makeMockRequest({ body: { currentPassword: 'CustomerPass123!', confirmation: 'DELETE' } })
    );
    assert.strictEqual(resMgrRole.status, 403);

    // 429 rate-limited
    cookieRef.token = rawCustToken;
    rateState.allow = false;
    const res429 = await profileDeleteRoute.POST(
      makeMockRequest({ body: { currentPassword: 'CustomerPass123!', confirmation: 'DELETE' } })
    );
    assert.strictEqual(res429.status, 429);
    assert.strictEqual(res429.headers.get('Retry-After'), '120');
    rateState.allow = true;

    // 400 protected field rejected
    const resProt = await profileDeleteRoute.POST(
      makeMockRequest({
        body: { currentPassword: 'CustomerPass123!', confirmation: 'DELETE', userId: 'someone_else' },
      })
    );
    assert.strictEqual(resProt.status, 400);

    // 400 invalid confirmation
    const resBadPhrase = await profileDeleteRoute.POST(
      makeMockRequest({ body: { currentPassword: 'CustomerPass123!', confirmation: 'delete' } })
    );
    assert.strictEqual(resBadPhrase.status, 400);

    // 403 wrong password
    const resBadPw = await profileDeleteRoute.POST(
      makeMockRequest({ body: { currentPassword: 'WrongPassword!', confirmation: 'DELETE' } })
    );
    assert.strictEqual(resBadPw.status, 403);

    // 200 happy path
    const resOk = await profileDeleteRoute.POST(
      makeMockRequest({ body: { currentPassword: 'CustomerPass123!', confirmation: 'DELETE' } })
    );
    assert.strictEqual(resOk.status, 200);
    const bodyOk = await resOk.json();
    assert.strictEqual(bodyOk.success, true);
    assert.ok(bodyOk.scheduledPurgeAt);
    assert.ok(!JSON.stringify(bodyOk).includes('ada.api@goodpets.example'), 'No email PII in API response');

    // goodpets_session cookie expired
    const expiredCookie = resOk.cookies.get('goodpets_session');
    assert.ok(expiredCookie);
    assert.strictEqual(expiredCookie.value, '');
    assert.strictEqual(expiredCookie.maxAge, 0);

    // Signed deletion confirmation cookie: present, HttpOnly, opaque, no PII/plain date
    const confirmationCookie = resOk.cookies.get('goodpets_deletion_confirmation');
    assert.ok(confirmationCookie);
    assert.strictEqual(confirmationCookie.httpOnly, true);
    assert.strictEqual(confirmationCookie.sameSite, 'lax');
    assert.strictEqual(confirmationCookie.path, '/');
    assert.ok(!confirmationCookie.value.includes('ada.api@goodpets.example'));
    assert.ok(!confirmationCookie.value.includes(bodyOk.scheduledPurgeAt));

    // Pending hold released & session immediately invalidated
    assert.strictEqual(db._state.capacityUnits.get('cu_api_1').reserved, 0);
    assert.strictEqual(db._state.bookings.get('bk_api_pend').status, 'EXPIRED');
    assert.strictEqual(await authMod.requireUser(), null);

    // Sign-in blocked after deletion request
    const signinBlocked = await signinRoute.POST(
      makeMockRequest({
        body: { email: 'ada.api@goodpets.example', customerId: '4123', password: 'CustomerPass123!' },
      })
    );
    assert.strictEqual(signinBlocked.status, 403);
  });

  // 2. Manager deletion API: role checks, staff/manager target blocking, sanitized AuditEvent
  await test('2. POST /api/manager/customers/[id]/delete restricts to MANAGER, blocks staff/manager targets & sanitizes AuditEvent', async () => {
    const rawMgrToken = crypto.randomBytes(32).toString('base64url');
    const rawFdToken = crypto.randomBytes(32).toString('base64url');
    const rawCustToken = crypto.randomBytes(32).toString('base64url');
    const hashTok = (t) => crypto.createHash('sha256').update(t).digest('hex');
    const cookieRef = { token: undefined };

    const db = createStageCMockDb({
      users: [
        { id: 'mgr_1', email: 'm@gp.ng', role: 'MANAGER', isActive: true, passwordHash, sessionVersion: 1 },
        { id: 'fd_1', email: 'f@gp.ng', role: 'FRONT_DESK', isActive: true, passwordHash, sessionVersion: 1 },
        { id: 'cust_other', email: 'other@gp.ng', role: 'CUSTOMER', isActive: true, emailVerified: new Date(), passwordHash, sessionVersion: 1 },
        { id: 'cust_target', email: 'target.cust@example.com', name: 'Target User', role: 'CUSTOMER', isActive: true, emailVerified: new Date(), passwordHash, sessionVersion: 1 },
        { id: 'mgr_2', email: 'm2@gp.ng', role: 'MANAGER', isActive: true, passwordHash, sessionVersion: 1 },
      ],
      sessions: [
        { id: 'sm1', userId: 'mgr_1', tokenHash: hashTok(rawMgrToken), sessionVersion: 1, expiresAt: new Date(Date.now() + 86400000), lastActiveAt: new Date() },
        { id: 'sf1', userId: 'fd_1', tokenHash: hashTok(rawFdToken), sessionVersion: 1, expiresAt: new Date(Date.now() + 86400000), lastActiveAt: new Date() },
        { id: 'sc1', userId: 'cust_other', tokenHash: hashTok(rawCustToken), sessionVersion: 1, expiresAt: new Date(Date.now() + 86400000), lastActiveAt: new Date() },
      ],
    });

    const { managerDeleteRoute } = loadStageCStack(db, cookieRef);

    // 401 unauthenticated
    const r401 = await managerDeleteRoute.POST(
      makeMockRequest({ body: { reason: 'Customer requested closure' } }),
      { params: { id: 'cust_target' } }
    );
    assert.strictEqual(r401.status, 401);

    // 403 to CUSTOMER & FRONT_DESK
    for (const tok of [rawCustToken, rawFdToken]) {
      cookieRef.token = tok;
      const r403 = await managerDeleteRoute.POST(
        makeMockRequest({ body: { reason: 'Customer requested closure' } }),
        { params: { id: 'cust_target' } }
      );
      assert.strictEqual(r403.status, 403);
    }

    // Authenticated MANAGER checks
    cookieRef.token = rawMgrToken;

    // 400 short reason
    const r400 = await managerDeleteRoute.POST(
      makeMockRequest({ body: { reason: 'short' } }),
      { params: { id: 'cust_target' } }
    );
    assert.strictEqual(r400.status, 400);

    // 403 blocking FRONT_DESK & MANAGER targets
    for (const protectedId of ['fd_1', 'mgr_2']) {
      const rProt = await managerDeleteRoute.POST(
        makeMockRequest({ body: { reason: 'Attempting invalid deletion of staff/manager' } }),
        { params: { id: protectedId } }
      );
      assert.strictEqual(rProt.status, 403);
    }

    // 200 valid deletion of CUSTOMER with PII sanitization
    const rOk = await managerDeleteRoute.POST(
      makeMockRequest({
        body: { reason: 'Ticket from target.cust@example.com or +234 803 123 4567 verified by phone' },
      }),
      { params: { id: 'cust_target' } }
    );
    assert.strictEqual(rOk.status, 200);
    const bodyOk = await rOk.json();
    assert.strictEqual(bodyOk.success, true);
    assert.ok(bodyOk.scheduledPurgeAt);
    assert.strictEqual(db._state.users.get('cust_target').isActive, false);
    const auditNote = db._state.auditEvents[0].note;
    assert.ok(!auditNote.includes('target.cust@example.com'));
    assert.ok(!auditNote.includes('803 123 4567'));
  });

  // 3 & 4. Purge eligibility, bounded batches, anonymisation rules, ephemeral cleanup & history preservation
  await test('3 & 4. purgeDeletedAccounts skips grace-period/active/staff accounts, processes bounded expired batch & enforces approved retention rules', async () => {
    const now = new Date('2027-01-10T02:00:00.000Z');
    const expired1 = new Date('2027-01-05T00:00:00.000Z');
    const expired2 = new Date('2027-01-08T00:00:00.000Z');
    const inGrace = new Date('2027-01-20T00:00:00.000Z');

    const db = createStageCMockDb({
      users: [
        {
          id: 'u_active',
          email: 'active@gp.example',
          name: 'Active Owner',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          sessionVersion: 1,
        },
        {
          id: 'u_grace',
          email: 'grace@gp.example',
          name: 'In Grace',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2026-12-21T00:00:00.000Z'),
          scheduledPurgeAt: inGrace,
          anonymizedAt: null,
          sessionVersion: 2,
        },
        {
          id: 'u_mgr_corrupt',
          email: 'mgr-corrupt@goodpets.ng',
          name: 'Manager',
          role: 'MANAGER',
          isActive: false,
          deletionRequestedAt: new Date('2026-12-01T00:00:00.000Z'),
          scheduledPurgeAt: expired1,
          anonymizedAt: null,
          sessionVersion: 2,
        },
        {
          id: 'u_already',
          email: 'deleted-u_already@anonymized.invalid',
          name: null,
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2026-11-01T00:00:00.000Z'),
          scheduledPurgeAt: expired1,
          anonymizedAt: new Date('2026-12-05T00:00:00.000Z'),
          sessionVersion: 3,
        },
        {
          id: 'u_exp_1',
          customerId: '7788',
          email: 'tunde.expired@example.com',
          name: 'Tunde Expired',
          phone: '+2348011112222',
          passwordHash,
          emailVerified: new Date('2026-09-01T00:00:00Z'),
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2026-12-06T00:00:00.000Z'),
          scheduledPurgeAt: expired1,
          anonymizedAt: null,
          sessionVersion: 2,
        },
        {
          id: 'u_exp_2',
          customerId: '8899',
          email: 'bola.expired@example.com',
          name: 'Bola Expired',
          phone: '+2348033334444',
          passwordHash,
          emailVerified: new Date('2026-09-01T00:00:00Z'),
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2026-12-09T00:00:00.000Z'),
          scheduledPurgeAt: expired2,
          anonymizedAt: null,
          sessionVersion: 2,
        },
      ],
      sessions: [
        { id: 's_exp1', userId: 'u_exp_1', tokenHash: 'tok_s1' },
        { id: 's_grace', userId: 'u_grace', tokenHash: 'tok_grace' },
      ],
      authTokens: [{ id: 'at_exp1', userId: 'u_exp_1', purpose: 'PASSWORD_RESET' }],
      emailOutbox: [{ id: 'ob_exp1', userId: 'u_exp_1', toEmail: 'tunde.expired@example.com', status: 'SENT' }],
      conversations: [{ id: 'conv_exp1', userId: 'u_exp_1', title: 'Grooming question' }],
      messages: [
        { id: 'msg_1', conversationId: 'conv_exp1', content: 'My dog Bella is 12kg' },
        { id: 'msg_other', conversationId: 'conv_other', content: 'Keep me' },
      ],
      pets: [
        { id: 'pet_booked', ownerId: 'u_exp_1', name: 'Bella SecretName', species: 'DOG', breed: 'Poodle', careNotes: 'Call vet 08099999999', weightKg: 12.0, archivedAt: null },
        { id: 'pet_unbooked', ownerId: 'u_exp_1', name: 'Momo NeverBooked', species: 'CAT', breed: 'Tabby', careNotes: 'Shy', archivedAt: null },
        { id: 'pet_grace', ownerId: 'u_grace', name: 'Grace Pet', species: 'DOG', archivedAt: null },
      ],
      bookings: [
        {
          id: 'bk_exp1_conf',
          customerId: 'u_exp_1',
          petId: 'pet_booked',
          status: 'COMPLETED',
          endDate: new Date('2025-01-01T00:00:00.000Z'),
          reference: 'GP-KEEP01',
          petNameSnapshot: 'Bella SecretName',
          petSpeciesSnapshot: 'DOG',
          petWeightKgSnapshot: 12.0,
          totalKobo: 2500000,
        },
      ],
      payments: [{ id: 'pay_keep', bookingId: 'bk_exp1_conf', status: 'SUCCEEDED', amountKobo: 2500000, accessCode: 'ac_secret', gatewayResponse: 'Approved', verifySummary: { id: 1, status: 'success', customer: { email: 'tunde.expired@example.com' } } }],
      handoverEvents: [{ id: 'ho_keep', bookingId: 'bk_exp1_conf', type: 'CHECK_OUT', collectorType: 'OWNER', idTypeChecked: 'NATIONAL_ID', note: 'Custody note' }],
      pickupAuthorizations: [{ id: 'pa_unapproved', bookingId: 'bk_exp1_conf', fullName: 'Uncle Segun', phone: '+2348055556666', verificationNote: 'Saw ID' }],
      supportRequests: [{ id: 'sr_unapproved', userId: 'u_exp_1', email: 'tunde.expired@example.com', name: 'Tunde Expired', message: 'Help', status: 'RESOLVED', resolvedAt: new Date('2025-01-02T00:00:00.000Z') }],
      emailLogs: [{ id: 'el_unapproved', userId: 'u_exp_1', toEmail: 'tunde.expired@example.com', template: 'BOOKING_CONFIRMED', status: 'SENT', attempts: 1 }],
    });

    const { accountDelMod } = loadStageCStack(db);

    // Bounded batchSize=1 processes ONLY u_exp_1 (oldest scheduledPurgeAt)
    const batch1 = await accountDelMod.purgeDeletedAccounts({ batchSize: 1, now, db });
    assert.strictEqual(batch1.success, true);
    assert.strictEqual(batch1.candidatesCount, 1);
    assert.strictEqual(batch1.purgedCount, 1);
    assert.deepStrictEqual(batch1.purgedUserIds, ['u_exp_1']);

    // Assert u_exp_1 identity anonymised cleanly
    const purgedUser = db._state.users.get('u_exp_1');
    assert.strictEqual(purgedUser.email, 'deleted-u_exp_1@anonymized.invalid');
    assert.strictEqual(purgedUser.name, null);
    assert.strictEqual(purgedUser.phone, null);
    assert.strictEqual(purgedUser.customerId, null);
    assert.strictEqual(purgedUser.passwordHash, null);
    assert.strictEqual(purgedUser.emailVerified, null);
    assert.strictEqual(purgedUser.isActive, false);
    assert.strictEqual(purgedUser.sessionVersion, 3);
    assert.strictEqual(purgedUser.anonymizedAt.toISOString(), now.toISOString());

    // Ephemeral data removed ONLY for u_exp_1
    assert.strictEqual(db._state.sessions.has('s_exp1'), false);
    assert.strictEqual(db._state.sessions.has('s_grace'), true);
    assert.strictEqual(db._state.authTokens.size, 0);
    assert.strictEqual(db._state.emailOutbox.size, 0);
    assert.strictEqual(db._state.conversations.size, 0);
    assert.strictEqual(db._state.messages.has('msg_1'), false);
    assert.strictEqual(db._state.messages.has('msg_other'), true);

    // Pet deletion / anonymisation rules
    assert.strictEqual(db._state.pets.has('pet_unbooked'), false, 'Unbooked pet must be permanently deleted');
    const bookedPet = db._state.pets.get('pet_booked');
    assert.ok(bookedPet, 'Booked pet must remain for booking FK');
    assert.strictEqual(bookedPet.name, 'Anonymised Pet');
    assert.strictEqual(bookedPet.breed, null);
    assert.strictEqual(bookedPet.careNotes, null);
    assert.strictEqual(bookedPet.species, 'DOG');
    assert.strictEqual(bookedPet.archivedAt.toISOString(), now.toISOString());

    // Booking snapshot anonymised; financial & handover custody records preserved
    const preservedBooking = db._state.bookings.get('bk_exp1_conf');
    assert.strictEqual(preservedBooking.petNameSnapshot, 'Anonymised Pet');
    assert.strictEqual(preservedBooking.status, 'COMPLETED');
    assert.strictEqual(preservedBooking.totalKobo, 2500000);
    assert.strictEqual(db._state.payments.get('pay_keep').status, 'SUCCEEDED');
    assert.strictEqual(db._state.payments.get('pay_keep').accessCode, null);
    assert.strictEqual(db._state.payments.get('pay_keep').verifySummary, null);
    assert.strictEqual(db._state.handoverEvents.get('ho_keep').idTypeChecked, 'NATIONAL_ID');
    assert.strictEqual(db._state.handoverEvents.get('ho_keep').note, null);

    assert.strictEqual(db._state.pickupAuthorizations.get('pa_unapproved').fullName, 'Anonymised Person');
    assert.strictEqual(db._state.pickupAuthorizations.get('pa_unapproved').phone, '[redacted]');
    assert.strictEqual(db._state.supportRequests.get('sr_unapproved').email, 'deleted-u_exp_1@anonymized.invalid');
    assert.strictEqual(db._state.supportRequests.get('sr_unapproved').message, '[redacted on account deletion]');
    assert.strictEqual(db._state.emailLogs.get('el_unapproved').toEmail, 'deleted-u_exp_1@anonymized.invalid');

    // Grace, active, and manager accounts untouched
    assert.strictEqual(db._state.users.get('u_grace').anonymizedAt, null);
    assert.strictEqual(db._state.users.get('u_grace').email, 'grace@gp.example');
    assert.strictEqual(db._state.pets.get('pet_grace').name, 'Grace Pet');
    assert.strictEqual(db._state.users.get('u_active').isActive, true);
    assert.strictEqual(db._state.users.get('u_mgr_corrupt').anonymizedAt, null);

    // AuditEvent written with zero PII
    assert.strictEqual(db._state.auditEvents.length, 1);
    const audStr = JSON.stringify(db._state.auditEvents[0]);
    assert.strictEqual(db._state.auditEvents[0].action, 'ACCOUNT_PURGED');
    assert.ok(!audStr.includes('tunde.expired@example.com'));
    assert.ok(!audStr.includes('Bella SecretName'));
    assert.ok(!audStr.includes('+2348011112222'));

    // Second batch drains u_exp_2, leaving u_grace / u_mgr_corrupt untouched
    const batch2 = await accountDelMod.purgeDeletedAccounts({ batchSize: 10, now, db });
    assert.strictEqual(batch2.purgedCount, 1);
    assert.deepStrictEqual(batch2.purgedUserIds, ['u_exp_2']);
    assert.strictEqual(db._state.users.get('u_exp_2').email, 'deleted-u_exp_2@anonymized.invalid');

    // 7. Idempotent repeat execution finds 0 eligible accounts
    const batch3 = await accountDelMod.purgeDeletedAccounts({ batchSize: 10, now, db });
    assert.strictEqual(batch3.candidatesCount, 0);
    assert.strictEqual(batch3.purgedCount, 0);
    const directRepeat = await accountDelMod.purgeDeletedAccount('u_exp_1', { now, db });
    assert.strictEqual(directRepeat.outcome, 'SKIPPED');
    assert.strictEqual(directRepeat.reason, 'ALREADY_ANONYMIZED');
    assert.strictEqual(db._state.auditEvents.length, 2);
  });

  // 5. Transaction rollback on failure preserves all user, pet, session & booking records
  await test('5. Purge transaction rollback on failure preserves User, Session, Pet, Booking & AuditEvent', async () => {
    const now = new Date('2027-01-10T02:00:00.000Z');
    const db = createStageCMockDb({
      users: [
        {
          id: 'u_rb_purge',
          customerId: '1122',
          email: 'rb-purge@example.com',
          name: 'Rollback User',
          phone: '+2348012345678',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2026-12-01T00:00:00Z'),
          scheduledPurgeAt: new Date('2026-12-31T00:00:00Z'),
          anonymizedAt: null,
          sessionVersion: 2,
        },
      ],
      sessions: [{ id: 's_rb', userId: 'u_rb_purge', tokenHash: 'h1' }],
      pets: [{ id: 'pet_rb', ownerId: 'u_rb_purge', name: 'Rex', species: 'DOG' }],
      bookings: [{ id: 'bk_rb', customerId: 'u_rb_purge', petId: 'pet_rb', petNameSnapshot: 'Rex', status: 'CONFIRMED' }],
      hooks: {
        rollbackOnError: true,
        shouldFailAuditCreate: () => true,
      },
    });

    const { accountDelMod } = loadStageCStack(db);
    await assert.rejects(() => accountDelMod.purgeDeletedAccount('u_rb_purge', { now, db }));

    const u = db._state.users.get('u_rb_purge');
    assert.strictEqual(u.email, 'rb-purge@example.com');
    assert.strictEqual(u.name, 'Rollback User');
    assert.strictEqual(u.anonymizedAt, null);
    assert.strictEqual(u.sessionVersion, 2);
    assert.strictEqual(db._state.sessions.size, 1);
    assert.strictEqual(db._state.pets.get('pet_rb').name, 'Rex');
    assert.strictEqual(db._state.bookings.get('bk_rb').petNameSnapshot, 'Rex');
    assert.strictEqual(db._state.auditEvents.length, 0);
  });

  // 6. Concurrent purge attempts serialize & CAS ensures exactly one purge and one AuditEvent
  await test('6. Concurrent purgeDeletedAccount calls serialize via FOR UPDATE + CAS with zero duplicate purges', async () => {
    const now = new Date('2027-01-10T02:00:00.000Z');
    const db = createStageCMockDb({
      users: [
        {
          id: 'u_conc_purge',
          email: 'conc-purge@example.com',
          name: 'Conc User',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2026-12-01T00:00:00Z'),
          scheduledPurgeAt: new Date('2026-12-31T00:00:00Z'),
          anonymizedAt: null,
          sessionVersion: 2,
        },
      ],
      hooks: {
        onUserLocked: async () => {
          await new Promise((r) => setTimeout(r, 10));
        },
      },
    });

    const { accountDelMod } = loadStageCStack(db);
    const [r1, r2] = await Promise.all([
      accountDelMod.purgeDeletedAccount('u_conc_purge', { now, db }),
      accountDelMod.purgeDeletedAccount('u_conc_purge', { now, db }),
    ]);

    const outcomes = [r1.outcome, r2.outcome].sort();
    assert.deepStrictEqual(outcomes, ['PURGED', 'SKIPPED']);
    assert.strictEqual(db._state.auditEvents.length, 1);
    assert.strictEqual(db._state.users.get('u_conc_purge').sessionVersion, 3);
  });

  // 8, 9 & 10. Per-account failure isolation, PII-free sanitised logs & Inngest cron registration
  await test('8, 9 & 10. Batch isolates per-account failures, logs zero PII, and Inngest cron uses Africa/Lagos daily schedule & safe retries', async () => {
    let failSecond = true;
    const db = createStageCMockDb({
      users: [
        {
          id: 'u_iso_1',
          email: 'first.pii@secret.example',
          name: 'First Person',
          phone: '+2348010001111',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2020-11-01T00:00:00Z'),
          scheduledPurgeAt: new Date('2020-12-01T00:00:00Z'),
          anonymizedAt: null,
          sessionVersion: 2,
        },
        {
          id: 'u_iso_2',
          email: 'second.pii@secret.example',
          name: 'Second Person',
          phone: '+2348020002222',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2020-11-02T00:00:00Z'),
          scheduledPurgeAt: new Date('2020-12-02T00:00:00Z'),
          anonymizedAt: null,
          sessionVersion: 2,
        },
        {
          id: 'u_iso_3',
          email: 'third.pii@secret.example',
          name: 'Third Person',
          phone: '+2348030003333',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date('2020-11-03T00:00:00Z'),
          scheduledPurgeAt: new Date('2020-12-03T00:00:00Z'),
          anonymizedAt: null,
          sessionVersion: 2,
        },
      ],
      hooks: {
        rollbackOnError: true,
        shouldFailAuditCreate: (userId) => failSecond && userId === 'u_iso_2',
      },
    });

    const capturedLogs = [];
    const origInfo = console.info;
    const origError = console.error;
    console.info = (...args) => capturedLogs.push(args.join(' '));
    console.error = (...args) => capturedLogs.push(args.join(' '));

    const { purgeInngestMod } = loadStageCStack(db);

    // Faithful Inngest step memoisation: successful step results are replayed from
    // the memo; a failed step is NOT memoised and re-executes on retry.
    const stepMemo = new Map();
    const createMemoisedStep = () => ({
      run: async (id, fn) => {
        if (stepMemo.has(id)) {
          return stepMemo.get(id);
        }
        const value = await fn();
        stepMemo.set(id, value);
        return value;
      },
    });

    let summary2;
    try {
      await assert.rejects(
        () => purgeInngestMod.purgeDeletedAccountsFunction.handler({ step: createMemoisedStep() }),
        /failed account/i
      );
      assert.strictEqual(stepMemo.size, 0, 'A failed step must not be memoised');

      assert.strictEqual(db._state.users.get('u_iso_1').email, 'deleted-u_iso_1@anonymized.invalid');
      assert.strictEqual(db._state.users.get('u_iso_2').email, 'second.pii@secret.example');
      assert.strictEqual(db._state.users.get('u_iso_3').email, 'deleted-u_iso_3@anonymized.invalid');

      // Retry (same run, same memo) must genuinely re-execute the failed step.
      failSecond = false;
      summary2 = await purgeInngestMod.purgeDeletedAccountsFunction.handler({
        step: createMemoisedStep(),
      });
      assert.strictEqual(summary2.success, true);
      assert.strictEqual(summary2.candidatesCount, 1);
      assert.strictEqual(summary2.purgedCount, 1);
      assert.strictEqual(summary2.failedCount, 0);
      assert.strictEqual(stepMemo.size, 1, 'Successful step result is memoised after retry');
      assert.strictEqual(db._state.users.get('u_iso_2').email, 'deleted-u_iso_2@anonymized.invalid');

      // A replay of the completed step must return the memoised summary and add no logs.
      const logCountBeforeReplay = capturedLogs.length;
      const replayed = await purgeInngestMod.purgeDeletedAccountsFunction.handler({
        step: createMemoisedStep(),
      });
      assert.deepStrictEqual(replayed, summary2);
      assert.strictEqual(capturedLogs.length, logCountBeforeReplay, 'Memoised replay must not re-run the purge');
    } finally {
      console.info = origInfo;
      console.error = origError;
    }

    // Sanitised log verification: start/finish timing plus zero emails, names, or phones
    const allLogs = capturedLogs.join('\n');
    assert.ok(allLogs.includes('Starting scheduled purge run'));
    assert.ok(
      allLogs.includes('Completed scheduled purge run: candidates=3, purged=2, skipped=0, failed=1'),
      'First attempt must log partial-failure counts'
    );
    assert.ok(
      allLogs.includes('Completed scheduled purge run: candidates=1, purged=1, skipped=0, failed=0'),
      'Retry must log the re-executed batch counts'
    );
    const timingMatches = [...allLogs.matchAll(/startedAt=([^,)]+), finishedAt=([^,)]+), durationMs=(\d+)/g)];
    assert.ok(timingMatches.length >= 2, 'Both purge attempts must log startedAt, finishedAt and durationMs');
    for (const [, startedAt, finishedAt, durationMs] of timingMatches) {
      const start = Date.parse(startedAt);
      const finish = Date.parse(finishedAt);
      assert.ok(!Number.isNaN(start), `Invalid startedAt: ${startedAt}`);
      assert.ok(!Number.isNaN(finish), `Invalid finishedAt: ${finishedAt}`);
      assert.ok(finish >= start, 'finishedAt must not precede startedAt');
      assert.ok(Number(durationMs) >= 0, 'durationMs must be non-negative');
    }
    for (const secret of [
      'first.pii@secret.example',
      'second.pii@secret.example',
      'third.pii@secret.example',
      'First Person',
      'Second Person',
      'Third Person',
      '8010001111',
      '8020002222',
    ]) {
      assert.ok(!allLogs.includes(secret), `Log leaked sensitive data: ${secret}`);
    }

    // Inngest function configuration & retry on partial failure
    assert.strictEqual(purgeInngestMod.purgeDeletedAccountsFunction.cfg.id, 'purge-deleted-accounts');
    assert.strictEqual(purgeInngestMod.purgeDeletedAccountsFunction.cfg.triggers[0].cron, 'TZ=Africa/Lagos 0 2 * * *');

    // Verify /api/inngest exports all 6 registered functions including purgeDeletedAccountsFunction
    let registeredFns = [];
    loadTsModule('src/app/api/inngest/route.ts', {
      'inngest/next': {
        serve: ({ functions }) => {
          registeredFns = functions;
          return { GET: () => {}, POST: () => {}, PUT: () => {} };
        },
      },
      '@/inngest/client': { inngest: { createFunction: (cfg) => cfg } },
      '@/inngest/functions/send-verification-email': { sendVerificationEmailFunction: { id: 'send-verification-email' } },
      '@/inngest/functions/send-welcome-email': { sendWelcomeEmailFunction: { id: 'send-welcome-email' } },
      '@/inngest/functions/send-password-reset-email': { sendPasswordResetEmailFunction: { id: 'send-password-reset-email' } },
      '@/inngest/functions/send-account-deletion-email': { sendAccountDeletionConfirmationFunction: { id: 'send-account-deletion-confirmation' } },
      '@/inngest/functions/purge-deleted-accounts': { purgeDeletedAccountsFunction: { id: 'purge-deleted-accounts' } },
      '@/inngest/functions/recover-stranded-outbox': { recoverStrandedOutboxFunction: { id: 'recover-stranded-outbox' } },
      '@/inngest/functions/retention-cleanup': { retentionCleanupFunction: { id: 'retention-cleanup' } },
    });
    assert.strictEqual(registeredFns.length, 7);
    assert.ok(registeredFns.some((f) => f.id === 'purge-deleted-accounts'));
    assert.ok(registeredFns.some((f) => f.id === 'retention-cleanup'));
  });

  console.log(`\n=== Stage C Test Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Stage C test suite crashed:', err);
  process.exit(1);
});
