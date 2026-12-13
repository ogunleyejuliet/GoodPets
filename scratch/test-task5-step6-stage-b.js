/**
 * GoodPets Task 5 Step 6 — Stage B Automated Test Suite
 *
 * Tests (against in-memory mocked Prisma/Nodemailer/Inngest layers — NOT a live database):
 * 1. Customer validation & self-only restriction (password, DELETE phrase, cross-user 403)
 * 2. Manager validation & role enforcement (403 to FRONT_DESK/CUSTOMER, blocks deleting staff/manager)
 * 3. Immediate account lock + exact 30-day UTC grace timestamps + FOR UPDATE row locks
 * 4. Immediate global session revocation + requireUser() invalidation
 * 5. AuthToken invalidation & ordinary pending EmailOutbox suppression/removal
 * 6. Unpaid PENDING_PAYMENT hold expiry & capacity release without double-release
 * 7. Preservation of CONFIRMED/COMPLETED bookings & Payment records
 * 8. Idempotent repeated deletion requests (no automatic account restoration, no grace extension, no duplicate EmailLog)
 * 9. Privacy-safe AuditEvent (emails & phone numbers redacted from manager reason)
 * 10. Final deletion-confirmation email via EmailLog + dedicated Inngest worker & fallback + allowlist + content checks
 * 11. Ordinary email workers still suppress locked account emails
 * 12. Concurrent deletion / late Paystack webhook interaction (confirmBookingPayment preserves Payment as SUCCEEDED -> NEEDS_ATTENTION)
 */
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { hash } = require('@node-rs/argon2');

console.log('=== GoodPets Task 5 Step 6 — Stage B: Central Account Deletion Tests ===\n');

const ROOT = path.resolve(__dirname, '..');
process.env.AUTH_SECRET = 'goodpets-stage-b-test-auth-secret-minimum-32-chars!';
process.env.VERIFICATION_CODE_SECRET = 'goodpets-stage-b-verif-secret-minimum-32-chars!';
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

function createMockDb(seed = {}) {
  const users = new Map((seed.users || []).map((u) => [u.id, { ...u }]));
  const pets = new Map((seed.pets || []).map((p) => [p.id, { ...p }]));
  const serviceConfigs = new Map((seed.serviceConfigs || []).map((c) => [c.serviceType, { ...c }]));
  const closures = [...(seed.closures || [])];
  const sessions = new Map((seed.sessions || []).map((s) => [s.id, { ...s }]));
  const authTokens = new Map((seed.authTokens || []).map((t) => [t.id, { ...t }]));
  const emailOutbox = new Map((seed.emailOutbox || []).map((o) => [o.id, { ...o }]));
  const bookings = new Map((seed.bookings || []).map((b) => [b.id, { ...b }]));
  const bookingUnits = new Map((seed.bookingUnits || []).map((bu) => [bu.id, { ...bu }]));
  const capacityUnits = new Map((seed.capacityUnits || []).map((cu) => [cu.id, { ...cu }]));
  const payments = new Map((seed.payments || []).map((p) => [p.id, { ...p }]));
  const auditEvents = [];
  const emailLogs = new Map();
  const lockCalls = [];

  // Simulated PostgreSQL row-level FOR UPDATE / FOR SHARE lock queue per table:key
  const rowLocks = new Map();
  let activeTxDepth = 0;
  let currentTxReleaseFns = [];

  async function acquireRowLock(lockKey, mode) {
    while (true) {
      const state = rowLocks.get(lockKey);
      if (!state) {
        rowLocks.set(lockKey, { mode, count: 1, waiters: [] });
        return () => releaseRowLock(lockKey);
      }
      if (state.mode === 'SHARE' && mode === 'SHARE' && state.waiters.length === 0) {
        state.count += 1;
        return () => releaseRowLock(lockKey);
      }
      await new Promise((resolve) => state.waiters.push(resolve));
    }
  }

  function releaseRowLock(lockKey) {
    const state = rowLocks.get(lockKey);
    if (!state) return;
    state.count -= 1;
    if (state.count <= 0) {
      rowLocks.delete(lockKey);
      const waiters = state.waiters;
      for (const w of waiters) w();
    }
  }

  function cloneMap(map) {
    return new Map([...map.entries()].map(([k, v]) => [k, structuredClone(v)]));
  }

  function restoreMap(target, snapshot) {
    target.clear();
    for (const [k, v] of snapshot.entries()) target.set(k, v);
  }

  const hooks = seed.hooks || {};

  const api = {
    _state: {
      users,
      pets,
      serviceConfigs,
      closures,
      sessions,
      authTokens,
      emailOutbox,
      bookings,
      bookingUnits,
      capacityUnits,
      payments,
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
        const capId = values[1];
        const cu = capacityUnits.get(capId);
        if (cu) {
          cu.reserved = Math.max(0, cu.reserved - dec);
          return 1;
        }
        return 0;
      }
      if (sql.includes('UPDATE "CapacityUnit"') && sql.includes('"reserved" + 1')) {
        const capId = values[0];
        const cu = capacityUnits.get(capId);
        if (cu && cu.reserved + 1 <= cu.capacity) {
          cu.reserved += 1;
          return 1;
        }
        return 0;
      }
      return 0;
    },
    user: {
      findMany: async ({ where = {}, orderBy, take } = {}) => {
        let rows = [...users.values()].filter((u) => {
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
            if (
              !u.scheduledPurgeAt ||
              new Date(u.scheduledPurgeAt).getTime() >
                new Date(where.scheduledPurgeAt.lte).getTime()
            ) {
              return false;
            }
          }
          return true;
        });
        if (orderBy?.scheduledPurgeAt === 'asc') {
          rows.sort(
            (a, b) =>
              new Date(a.scheduledPurgeAt).getTime() -
              new Date(b.scheduledPurgeAt).getTime()
          );
        }
        if (typeof take === 'number') {
          rows = rows.slice(0, take);
        }
        return rows.map((r) => ({ ...r }));
      },
      findUnique: async ({ where }) => {
        const u = where.id
          ? users.get(where.id)
          : [...users.values()].find((x) => x.email === where.email);
        return u ? { ...u } : null;
      },
      update: async ({ where, data }) => {
        const u = users.get(where.id);
        if (!u) throw new Error('User not found');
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
      updateMany: async ({ where = {}, data = {} }) => {
        let count = 0;
        for (const u of users.values()) {
          if (where.id && u.id !== where.id) continue;
          if (where.role && u.role !== where.role) continue;
          if ('anonymizedAt' in where) {
            if (where.anonymizedAt === null && u.anonymizedAt != null) continue;
            if (where.anonymizedAt?.not === null && u.anonymizedAt == null) continue;
          }
          if ('deletionRequestedAt' in where) {
            if (where.deletionRequestedAt === null && u.deletionRequestedAt != null) continue;
            if (where.deletionRequestedAt?.not === null && u.deletionRequestedAt == null) continue;
          }
          if (where.scheduledPurgeAt?.gt) {
            const cutoff = new Date(where.scheduledPurgeAt.gt).getTime();
            if (!u.scheduledPurgeAt || new Date(u.scheduledPurgeAt).getTime() <= cutoff) continue;
          }
          if (where.scheduledPurgeAt?.lte) {
            const cutoff = new Date(where.scheduledPurgeAt.lte).getTime();
            if (!u.scheduledPurgeAt || new Date(u.scheduledPurgeAt).getTime() > cutoff) continue;
          }
          if (data.sessionVersion && typeof data.sessionVersion === 'object' && data.sessionVersion.increment) {
            u.sessionVersion += data.sessionVersion.increment;
          }
          for (const [k, v] of Object.entries(data)) {
            if (k !== 'sessionVersion' || typeof v === 'number') {
              u[k] = v;
            }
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
          if (where.tokenHash && s.tokenHash !== where.tokenHash) continue;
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
      findUnique: async ({ where }) => (emailOutbox.get(where.id) ? { ...emailOutbox.get(where.id) } : null),
      updateMany: async ({ where, data }) => {
        const rec = emailOutbox.get(where.id);
        if (!rec) return { count: 0 };
        if (where.OR && rec.status !== 'PENDING') return { count: 0 };
        Object.assign(rec, data);
        if (data.attempts?.increment) rec.attempts = (rec.attempts || 0) + data.attempts.increment;
        return { count: 1 };
      },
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
    pet: {
      findFirst: async ({ where }) => {
        for (const p of pets.values()) {
          if (where.id && p.id !== where.id) continue;
          if (where.ownerId && p.ownerId !== where.ownerId) continue;
          if ('archivedAt' in where && where.archivedAt === null && p.archivedAt != null) continue;
          return { ...p };
        }
        return null;
      },
    },
    serviceConfig: {
      findUnique: async ({ where }) => serviceConfigs.get(where.serviceType) || null,
    },
    closure: {
      findMany: async () => [...closures],
    },
    booking: {
      findMany: async ({ where }) => {
        return [...bookings.values()]
          .filter((b) => {
            if (where.customerId && b.customerId !== where.customerId) return false;
            if (where.status && b.status !== where.status) return false;
            return true;
          })
          .sort((a, z) => a.id.localeCompare(z.id))
          .map((b) => ({
            ...b,
            units: [...bookingUnits.values()].filter((u) => u.bookingId === b.id && u.releasedAt === null),
          }));
      },
      findUnique: async ({ where, include }) => {
        let b = null;
        if (where.id) b = bookings.get(where.id);
        else if (where.reference) b = [...bookings.values()].find((x) => x.reference === where.reference);
        else if (where.customerId_idempotencyKey) {
          b = [...bookings.values()].find(
            (x) =>
              x.customerId === where.customerId_idempotencyKey.customerId &&
              x.idempotencyKey === where.customerId_idempotencyKey.idempotencyKey
          );
        }
        if (!b) return null;
        if (include?.units) {
          return {
            ...b,
            units: [...bookingUnits.values()]
              .filter((u) => u.bookingId === b.id)
              .map((u) => ({ ...u, capacityUnit: capacityUnits.get(u.capacityUnitId) })),
          };
        }
        return { ...b };
      },
      findFirst: async ({ where }) => {
        for (const b of bookings.values()) {
          if (where.petId && b.petId !== where.petId) continue;
          if (where.OR) {
            const matched = where.OR.some((cond) => {
              if (cond.status === 'CONFIRMED' && b.status === 'CONFIRMED') return true;
              if (cond.status === 'PENDING_PAYMENT' && b.status === 'PENDING_PAYMENT') {
                if (cond.holdExpiresAt?.gt && !(b.holdExpiresAt > cond.holdExpiresAt.gt)) return false;
                return true;
              }
              return false;
            });
            if (!matched) continue;
          }
          if (where.startDate?.lte && b.startDate > where.startDate.lte) continue;
          if (where.endDate?.gte && b.endDate < where.endDate.gte) continue;
          return { ...b };
        }
        return null;
      },
      count: async ({ where }) => {
        let count = 0;
        for (const b of bookings.values()) {
          if (where.customerId && b.customerId !== where.customerId) continue;
          if (where.status && b.status !== where.status) continue;
          if (where.holdExpiresAt?.gt && !(b.holdExpiresAt > where.holdExpiresAt.gt)) continue;
          count++;
        }
        return count;
      },
      create: async ({ data }) => {
        const rec = { id: 'bk_' + crypto.randomUUID(), createdAt: new Date(), ...data };
        bookings.set(rec.id, rec);
        return { ...rec };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const b of bookings.values()) {
          if (where.id?.in && !where.id.in.includes(b.id)) continue;
          if (typeof where.id === 'string' && b.id !== where.id) continue;
          if (where.status && b.status !== where.status) continue;
          Object.assign(b, data);
          count++;
        }
        return { count };
      },
      update: async ({ where, data }) => {
        const b = bookings.get(where.id);
        Object.assign(b, data);
        return { ...b };
      },
    },
    bookingUnit: {
      findMany: async ({ where }) => {
        const list = [];
        for (const bu of bookingUnits.values()) {
          if (where.capacityUnitId && bu.capacityUnitId !== where.capacityUnitId) continue;
          if ('releasedAt' in where && where.releasedAt === null && bu.releasedAt !== null) continue;
          if (where.booking) {
            const b = bookings.get(bu.bookingId);
            if (!b) continue;
            if (where.booking.status && b.status !== where.booking.status) continue;
            if (where.booking.holdExpiresAt?.lt && !(b.holdExpiresAt < where.booking.holdExpiresAt.lt)) continue;
          }
          list.push({ ...bu });
        }
        if (hooks.onAfterRootExpiredUnitFindMany) {
          await hooks.onAfterRootExpiredUnitFindMany(list);
        }
        return list;
      },
      createMany: async ({ data }) => {
        for (const row of data) {
          const rec = { id: 'bu_' + crypto.randomUUID(), releasedAt: null, ...row };
          bookingUnits.set(rec.id, rec);
        }
        return { count: data.length };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const bu of bookingUnits.values()) {
          if (typeof where.id === 'string' && bu.id !== where.id) continue;
          if (where.id?.in && !where.id.in.includes(bu.id)) continue;
          if ('releasedAt' in where && where.releasedAt === null && bu.releasedAt !== null) continue;
          Object.assign(bu, data);
          count++;
        }
        return { count };
      },
    },
    capacityUnit: {
      findUnique: async ({ where }) => (capacityUnits.get(where.id) ? { ...capacityUnits.get(where.id) } : null),
      upsert: async ({ where, create }) => {
        const key = where.serviceType_serviceDate_slotCode;
        const existing = [...capacityUnits.values()].find(
          (cu) =>
            cu.serviceType === key.serviceType &&
            new Date(cu.serviceDate).getTime() === new Date(key.serviceDate).getTime() &&
            cu.slotCode === key.slotCode
        );
        if (existing) return { ...existing };
        const rec = { id: 'cu_' + crypto.randomUUID(), ...create };
        capacityUnits.set(rec.id, rec);
        return { ...rec };
      },
      update: async ({ where, data }) => {
        const cu = capacityUnits.get(where.id);
        if (data.reserved?.decrement) cu.reserved = Math.max(0, cu.reserved - data.reserved.decrement);
        if (data.reserved?.increment) cu.reserved += data.reserved.increment;
        return { ...cu };
      },
    },
    payment: {
      findUnique: async ({ where }) => {
        const p = [...payments.values()].find((x) => x.reference === where.reference || x.id === where.id);
        if (!p) return null;
        const b = bookings.get(p.bookingId);
        return {
          ...p,
          booking: b
            ? {
                ...b,
                units: [...bookingUnits.values()]
                  .filter((u) => u.bookingId === b.id)
                  .map((u) => ({ ...u, capacityUnit: capacityUnits.get(u.capacityUnitId) })),
              }
            : null,
        };
      },
      findFirst: async ({ where }) => {
        return [...payments.values()].find(
          (p) => p.bookingId === where.bookingId && p.status === where.status
        ) || null;
      },
      update: async ({ where, data }) => {
        const p = payments.get(where.id);
        Object.assign(p, data);
        return { ...p };
      },
    },
    auditEvent: {
      create: async ({ data }) => {
        const ev = { id: 'aud_' + crypto.randomUUID(), createdAt: new Date(), ...data };
        auditEvents.push(ev);
        return ev;
      },
    },
    emailLog: {
      create: async ({ data }) => {
        if (hooks.failOnEmailLogCreate) {
          throw new Error(hooks.failOnEmailLogCreate);
        }
        for (const existing of emailLogs.values()) {
          if (existing.dedupeKey === data.dedupeKey) {
            const err = new Error('Unique constraint on dedupeKey');
            err.code = 'P2002';
            throw err;
          }
        }
        const rec = { id: 'eml_' + crypto.randomUUID(), createdAt: new Date(), sentAt: null, lastError: null, ...data };
        emailLogs.set(rec.id, rec);
        return { ...rec };
      },
      findUnique: async ({ where }) => (emailLogs.get(where.id) ? { ...emailLogs.get(where.id) } : null),
      updateMany: async ({ where, data }) => {
        const rec = emailLogs.get(where.id);
        if (!rec) return { count: 0 };
        if (where.status?.in && !where.status.in.includes(rec.status)) return { count: 0 };
        if (typeof where.status === 'string' && rec.status !== where.status) return { count: 0 };
        if (where.attempts !== undefined && rec.attempts !== where.attempts) return { count: 0 };
        if ('lastError' in where && (rec.lastError ?? null) !== (where.lastError ?? null)) {
          return { count: 0 };
        }
        if (data.attempts?.increment) {
          rec.attempts += data.attempts.increment;
        }
        for (const [k, v] of Object.entries(data)) {
          if (k !== 'attempts') rec[k] = v;
        }
        return { count: 1 };
      },
      update: async ({ where, data }) => {
        const rec = emailLogs.get(where.id);
        Object.assign(rec, data);
        return { ...rec };
      },
    },
    $transaction: async (fn) => {
      const txReleaseFns = [];
      const txClient = {
        ...api,
        $queryRaw: async (strings, ...values) => {
          const sql = strings.join('?');
          lockCalls.push({ sql, values });
          if (sql.includes('FROM "User"') && (sql.includes('FOR UPDATE') || sql.includes('FOR SHARE'))) {
            const mode = sql.includes('FOR SHARE') ? 'SHARE' : 'UPDATE';
            const release = await acquireRowLock(`User:${values[0]}`, mode);
            txReleaseFns.push(release);
            if (hooks.onUserLockAcquired) {
              await hooks.onUserLockAcquired({ userId: values[0], mode });
            }
          }
          return [{ id: values[0] || 'locked' }];
        },
        booking: {
          ...api.booking,
          findMany: async (args) => {
            if (hooks.onPendingBookingScan) {
              await hooks.onPendingBookingScan(args);
            }
            return api.booking.findMany(args);
          },
        },
        bookingUnit: {
          ...api.bookingUnit,
          findMany: async (args) => {
            const res = await api.bookingUnit.findMany(args);
            if (hooks.onAfterExpiredUnitFindMany) {
              await hooks.onAfterExpiredUnitFindMany(res);
            }
            return res;
          },
        },
      };

      const snap = hooks.rollbackOnError
        ? {
            users: cloneMap(users),
            pets: cloneMap(pets),
            sessions: cloneMap(sessions),
            authTokens: cloneMap(authTokens),
            emailOutbox: cloneMap(emailOutbox),
            bookings: cloneMap(bookings),
            bookingUnits: cloneMap(bookingUnits),
            capacityUnits: cloneMap(capacityUnits),
            payments: cloneMap(payments),
            auditEvents: structuredClone(auditEvents),
            emailLogs: cloneMap(emailLogs),
          }
        : null;

      try {
        return await fn(txClient);
      } catch (err) {
        if (snap) {
          restoreMap(users, snap.users);
          restoreMap(pets, snap.pets);
          restoreMap(sessions, snap.sessions);
          restoreMap(authTokens, snap.authTokens);
          restoreMap(emailOutbox, snap.emailOutbox);
          restoreMap(bookings, snap.bookings);
          restoreMap(bookingUnits, snap.bookingUnits);
          restoreMap(capacityUnits, snap.capacityUnits);
          restoreMap(payments, snap.payments);
          auditEvents.length = 0;
          auditEvents.push(...snap.auditEvents);
          restoreMap(emailLogs, snap.emailLogs);
        }
        throw err;
      } finally {
        for (const rel of txReleaseFns.reverse()) rel();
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

  function loadStageBModules(mockDb, currentCookieRef = { token: undefined }) {
    const mockInngest = {
      events: [],
      createFunction: (_cfg, handler) => handler,
      send: async (evt) => {
        mockInngest.events.push(evt);
      },
    };
    const authMod = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': mockDb,
      'next/headers': { cookies: () => ({ get: () => (currentCookieRef.token ? { value: currentCookieRef.token } : undefined) }) },
    });
    const valMod = loadTsModule('src/lib/validations/account-deletion.ts');
    const outboxMod = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': mockDb,
      '@/lib/auth': authMod,
    });
    const emailMod = loadTsModule('src/lib/email.ts', {
      '@/lib/outbox': outboxMod,
    });
    const deletionEmailWorker = loadTsModule('src/inngest/functions/send-account-deletion-email.ts', {
      '@/lib/prisma': mockDb,
      '@/lib/email': emailMod,
      '@/inngest/client': { inngest: mockInngest },
    });
    const serviceMod = loadTsModule('src/lib/account-deletion.ts', {
      '@/lib/prisma': mockDb,
      '@/lib/auth': authMod,
      '@/lib/validations/account-deletion': valMod,
      '@/inngest/client': { inngest: mockInngest },
      '@/inngest/functions/send-account-deletion-email': deletionEmailWorker,
    });
    return { mockInngest, authMod, valMod, outboxMod, emailMod, deletionEmailWorker, serviceMod };
  }

  // 1 & 2. Validation & role / target restrictions
  await test('1 & 2. Customer & Manager validation, cross-user 403, role restrictions, and protected staff/manager target blocking', async () => {
    const db = createMockDb({
      users: [
        { id: 'cust1', email: 'c1@ex.com', name: 'Ada', role: 'CUSTOMER', isActive: true, passwordHash, sessionVersion: 1 },
        { id: 'cust2', email: 'c2@ex.com', name: 'Bola', role: 'CUSTOMER', isActive: true, passwordHash, sessionVersion: 1 },
        { id: 'fd1', email: 'fd@goodpets.ng', name: 'Front Desk', role: 'FRONT_DESK', isActive: true, passwordHash, sessionVersion: 1 },
        { id: 'mgr1', email: 'mgr@goodpets.ng', name: 'Manager', role: 'MANAGER', isActive: true, passwordHash, sessionVersion: 1 },
        { id: 'mgr2', email: 'mgr2@goodpets.ng', name: 'Manager 2', role: 'MANAGER', isActive: true, passwordHash, sessionVersion: 1 },
      ],
    });
    const { serviceMod, valMod } = loadStageBModules(db);

    // Schema strictness rejects unexpected fields
    assert.strictEqual(
      valMod.customerAccountDeletionSchema.safeParse({
        currentPassword: 'x',
        confirmation: 'DELETE',
        userId: 'cust2',
      }).success,
      false
    );

    // Wrong confirmation phrase ('delete' lowercase)
    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'cust1',
          actorId: 'cust1',
          actorRole: 'CUSTOMER',
          currentPassword: 'CustomerPass123!',
          confirmation: 'delete',
          db,
        }),
      (e) => e.statusCode === 400
    );

    // Wrong current password
    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'cust1',
          actorId: 'cust1',
          actorRole: 'CUSTOMER',
          currentPassword: 'WrongPassword!',
          confirmation: 'DELETE',
          db,
        }),
      (e) => e.statusCode === 403 && e.code === 'INVALID_PASSWORD'
    );

    // Customer trying to delete another customer
    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'cust2',
          actorId: 'cust1',
          actorRole: 'CUSTOMER',
          currentPassword: 'CustomerPass123!',
          confirmation: 'DELETE',
          db,
        }),
      (e) => e.statusCode === 403
    );

    // FRONT_DESK rejected
    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'cust1',
          actorId: 'fd1',
          actorRole: 'FRONT_DESK',
          reason: 'Customer called to close account',
          db,
        }),
      (e) => e.statusCode === 403
    );

    // Manager short reason rejected
    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'cust1',
          actorId: 'mgr1',
          actorRole: 'MANAGER',
          reason: 'too short',
          db,
        }),
      (e) => e.statusCode === 400
    );

    // Manager cannot delete FRONT_DESK or MANAGER accounts
    for (const protectedTarget of ['fd1', 'mgr2']) {
      await assert.rejects(
        () =>
          serviceMod.requestAccountDeletion({
            targetUserId: protectedTarget,
            actorId: 'mgr1',
            actorRole: 'MANAGER',
            reason: 'Attempting invalid deletion of staff account',
            db,
          }),
        (e) => e.statusCode === 403 && e.code === 'PROTECTED_ROLE'
      );
    }

    // Missing customer -> 404
    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'nonexistent',
          actorId: 'mgr1',
          actorRole: 'MANAGER',
          reason: 'Customer requested account closure via phone',
          db,
        }),
      (e) => e.statusCode === 404
    );
  });

  // 3-9. Full transactional soft-delete, 30d grace, sessions, tokens, outbox, holds, confirmed preservation, idempotency, privacy audit
  await test('3-9. Customer deletion locks immediately, sets 30d grace, revokes sessions/tokens/outbox, releases pending holds, preserves confirmed/payments, writes sanitized AuditEvent, and is idempotent', async () => {
    const rawSess1 = crypto.randomBytes(32).toString('base64url');
    const rawSess2 = crypto.randomBytes(32).toString('base64url');
    const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
    const cookieRef = { token: rawSess1 };

    const db = createMockDb({
      users: [
        {
          id: 'cust_ada',
          email: 'ada@goodpets.example',
          name: 'Ada Obi',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          passwordHash,
          sessionVersion: 1,
        },
      ],
      sessions: [
        {
          id: 's1',
          userId: 'cust_ada',
          tokenHash: hashToken(rawSess1),
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 86400000),
          lastActiveAt: new Date(),
        },
        {
          id: 's2',
          userId: 'cust_ada',
          tokenHash: hashToken(rawSess2),
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 86400000),
          lastActiveAt: new Date(),
        },
      ],
      authTokens: [
        { id: 'at1', userId: 'cust_ada', purpose: 'PASSWORD_RESET', usedAt: null },
        { id: 'at2', userId: 'cust_ada', purpose: 'EMAIL_VERIFICATION', usedAt: null },
      ],
      emailOutbox: [
        { id: 'ob1', userId: 'cust_ada', status: 'PENDING', encryptedPayload: 'enc1' },
        { id: 'ob2', userId: 'cust_ada', status: 'PROCESSING', encryptedPayload: 'enc2' },
        { id: 'ob3', userId: 'cust_ada', status: 'SENT', encryptedPayload: null },
      ],
      capacityUnits: [
        { id: 'cu_pend_1', capacity: 2, reserved: 2 },
        { id: 'cu_conf_1', capacity: 2, reserved: 1 },
      ],
      bookings: [
        { id: 'bk_pend', customerId: 'cust_ada', status: 'PENDING_PAYMENT', reference: 'GP-PEND01', totalKobo: 1200000 },
        { id: 'bk_conf', customerId: 'cust_ada', status: 'CONFIRMED', reference: 'GP-CONF01', totalKobo: 2500000 },
      ],
      bookingUnits: [
        { id: 'bu_pend_1', bookingId: 'bk_pend', capacityUnitId: 'cu_pend_1', releasedAt: null },
        { id: 'bu_pend_already', bookingId: 'bk_pend', capacityUnitId: 'cu_pend_1', releasedAt: new Date('2026-11-20T00:00:00Z') },
        { id: 'bu_conf_1', bookingId: 'bk_conf', capacityUnitId: 'cu_conf_1', releasedAt: null },
      ],
      payments: [
        { id: 'pay_conf', bookingId: 'bk_conf', reference: 'PAY-GP-CONF01-AAAA', status: 'SUCCEEDED', amountKobo: 2500000 },
      ],
    });

    const { authMod, serviceMod, mockInngest } = loadStageBModules(db, cookieRef);

    // Before deletion, active session passes requireUser()
    assert.ok((await authMod.requireUser()) !== null, 'Session must be active before deletion');

    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const res1 = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_ada',
      actorId: 'cust_ada',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      now: fixedNow,
      db,
    });

    assert.strictEqual(res1.success, true);
    assert.strictEqual(res1.alreadyRequested, false);
    assert.strictEqual(res1.releasedBookingsCount, 1);
    assert.strictEqual(res1.releasedCapacityUnitsCount, 1, 'Already-released unit must NOT double-decrement');
    assert.strictEqual(res1.invalidatedTokensCount, 2);
    assert.strictEqual(res1.suppressedOutboxCount, 2, 'Only non-SENT outbox rows deleted');
    assert.ok(res1.emailLogId);
    assert.strictEqual(res1.emailDeliveryStatus, 'QUEUED');

    // Verify FOR UPDATE lock called on User and PENDING_PAYMENT Booking
    assert.ok(db._state.lockCalls.some((c) => c.sql.includes('FROM "User"') && c.sql.includes('FOR UPDATE')));
    assert.ok(db._state.lockCalls.some((c) => c.sql.includes('FROM "Booking"') && c.sql.includes('FOR UPDATE')));

    // Verify account locked & exact 30-day UTC window
    const updatedUser = db._state.users.get('cust_ada');
    assert.strictEqual(updatedUser.isActive, false);
    assert.strictEqual(updatedUser.deletionRequestedAt.toISOString(), '2026-12-07T12:00:00.000Z');
    assert.strictEqual(updatedUser.scheduledPurgeAt.toISOString(), '2027-01-06T12:00:00.000Z');
    assert.strictEqual(updatedUser.anonymizedAt, null, 'Stage B must NOT prematurely anonymize');
    assert.strictEqual(updatedUser.sessionVersion, 2);

    // Sessions revoked across browsers & requireUser() returns null
    assert.strictEqual(db._state.sessions.size, 0);
    assert.strictEqual(await authMod.requireUser(), null);
    cookieRef.token = rawSess2;
    assert.strictEqual(await authMod.requireUser(), null);

    // Tokens cleared & ordinary outbox suppressed
    assert.strictEqual(db._state.authTokens.size, 0);
    assert.strictEqual(db._state.emailOutbox.size, 1); // Only historical SENT kept

    // Unpaid hold expired & capacity decremented once; CONFIRMED booking & Payment preserved
    assert.strictEqual(db._state.bookings.get('bk_pend').status, 'EXPIRED');
    assert.ok(db._state.bookingUnits.get('bu_pend_1').releasedAt instanceof Date);
    assert.strictEqual(db._state.capacityUnits.get('cu_pend_1').reserved, 1);

    assert.strictEqual(db._state.bookings.get('bk_conf').status, 'CONFIRMED');
    assert.strictEqual(db._state.bookingUnits.get('bu_conf_1').releasedAt, null);
    assert.strictEqual(db._state.capacityUnits.get('cu_conf_1').reserved, 1);
    assert.strictEqual(db._state.payments.get('pay_conf').status, 'SUCCEEDED');

    // AuditEvent contains zero PII
    assert.strictEqual(db._state.auditEvents.length, 1);
    const auditSerialized = JSON.stringify(db._state.auditEvents[0]);
    assert.ok(!auditSerialized.includes('ada@goodpets.example'));
    assert.ok(!auditSerialized.includes('Ada Obi'));

    // EmailLog created for final confirmation exception & Inngest event queued
    const logRec = db._state.emailLogs.get(res1.emailLogId);
    assert.strictEqual(logRec.template, 'ACCOUNT_DELETION_CONFIRMATION');
    assert.strictEqual(logRec.status, 'PENDING');
    assert.strictEqual(mockInngest.events.length, 1);
    assert.strictEqual(mockInngest.events[0].name, 'account/deletion-confirmation.email.requested');

    // Idempotent repeat call (e.g. manager clicking delete later) does NOT restore, extend purge date, or queue second email
    const laterTime = new Date('2026-12-20T00:00:00.000Z');
    const res2 = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_ada',
      actorId: 'cust_ada',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      now: laterTime,
      db,
    });
    assert.strictEqual(res2.alreadyRequested, true);
    assert.strictEqual(res2.scheduledPurgeAt, '2027-01-06T12:00:00.000Z', 'Grace period must never extend');
    assert.strictEqual(updatedUser.isActive, false);
    assert.strictEqual(updatedUser.sessionVersion, 2, 'Repeat deletion request must not increment sessionVersion');
    assert.strictEqual(db._state.emailLogs.size, 1);
    assert.strictEqual(mockInngest.events.length, 1);

    // HTML escaping on greetingName in deletion confirmation email HTML
    const { emailMod } = loadStageBModules(db);
    const rendered = emailMod.buildAccountDeletionEmailContent({
      recipientEmail: 'ada@goodpets.example',
      name: '<script>alert("xss")</script> & Ada',
      deletionRequestedAt: fixedNow,
      scheduledPurgeAt: new Date('2027-01-06T12:00:00.000Z'),
    });
    assert.ok(!rendered.html.includes('<script>'), 'Raw <script> tag must be escaped in HTML email');
    assert.ok(rendered.html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Ada'));
  });

  // 9b. Manager deletion strips PII from AuditEvent note
  await test('9b. Manager-initiated customer deletion redacts PII from AuditEvent.note & executes cleanly', async () => {
    const db = createMockDb({
      users: [
        { id: 'mgr_1', email: 'mgr@goodpets.ng', role: 'MANAGER', isActive: true, sessionVersion: 1 },
        { id: 'cust_target', email: 'victim@example.com', name: 'Chidi', role: 'CUSTOMER', isActive: true, sessionVersion: 1 },
      ],
    });
    const { serviceMod } = loadStageBModules(db);

    const res = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_target',
      actorId: 'mgr_1',
      actorRole: 'MANAGER',
      reason: 'Verified email request from victim@example.com or 08031234567 to delete account',
      db,
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(db._state.users.get('cust_target').isActive, false);
    assert.strictEqual(db._state.auditEvents.length, 1);
    const note = db._state.auditEvents[0].note;
    assert.ok(!note.includes('victim@example.com'), 'Email must be scrubbed from AuditEvent.note');
    assert.ok(!note.includes('08031234567'), 'Phone must be scrubbed from AuditEvent.note');
    assert.ok(note.includes('[redacted-email]'));
    assert.ok(note.includes('[redacted-phone]'));
  });

  // 10 & 11. Dedicated final confirmation worker sends exception + Inngest fallback + ordinary workers still suppress + /api/inngest registers function
  await test('10 & 11. Final confirmation email exception delivers via EmailLog/worker & fallback while ordinary workers remain locked', async () => {
    const db = createMockDb({
      users: [
        {
          id: 'cust_mail',
          email: 'final@goodpets.example',
          name: 'Ngozi',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      emailOutbox: [
        {
          id: 'obx_ordinary_sent_race',
          userId: 'cust_mail',
          toEmail: 'final@goodpets.example',
          status: 'SENT', // existing row stays untouched
          attempts: 1,
          encryptedPayload: null,
        },
      ],
    });

    const sentPayloads = [];
    const mockTransporter = {
      sendMail: async (mail) => {
        sentPayloads.push(mail);
        return { messageId: 'del-msg-001' };
      },
    };

    const failingInngest = {
      send: async () => {
        throw new Error('Inngest offline during deletion request');
      },
    };

    const valMod = loadTsModule('src/lib/validations/account-deletion.ts');
    const authMod = loadTsModule('src/lib/auth.ts', {
      '@/lib/prisma': db,
      'next/headers': { cookies: () => ({ get: () => undefined }) },
    });
    const outboxMod = loadTsModule('src/lib/outbox.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
    });
    const emailMod = loadTsModule('src/lib/email.ts', {
      '@/lib/outbox': outboxMod,
    });
    const delWorker = loadTsModule('src/inngest/functions/send-account-deletion-email.ts', {
      '@/lib/prisma': db,
      '@/lib/email': emailMod,
      '@/inngest/client': { inngest: { createFunction: (_c, h) => h } },
    });
    const serviceMod = loadTsModule('src/lib/account-deletion.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
      '@/lib/validations/account-deletion': valMod,
      '@/inngest/client': { inngest: failingInngest },
      '@/inngest/functions/send-account-deletion-email': delWorker,
    });

    const res = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_mail',
      actorId: 'cust_mail',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      db,
      inngestClient: failingInngest,
      transporter: mockTransporter,
    });

    assert.strictEqual(res.emailDeliveryStatus, 'SENT_FALLBACK');
    assert.strictEqual(sentPayloads.length, 1);
    const mail = sentPayloads[0];
    assert.ok(mail.text.includes('locked'));
    assert.ok(mail.text.includes('30-day'));
    assert.ok(mail.text.includes('restore access'));
    assert.ok(mail.text.includes('cannot be restored') === false);

    const emailLog = db._state.emailLogs.get(res.emailLogId);
    assert.strictEqual(emailLog.status, 'SENT');
    assert.strictEqual(emailLog.providerMessageId, 'del-msg-001');

    // Duplicate delivery attempt skips cleanly (idempotent CAS)
    const dupe = await delWorker.processAccountDeletionEmailLog(res.emailLogId, {
      transporter: mockTransporter,
      db,
    });
    assert.strictEqual(dupe.status, 'SKIPPED');
    assert.strictEqual(dupe.reason, 'ALREADY_SENT');
    assert.strictEqual(sentPayloads.length, 1);

    // Ordinary verification worker STILL suppresses any queued outbox mail on the same locked user
    db._state.emailOutbox.set('obx_ord_test', {
      id: 'obx_ord_test',
      userId: 'cust_mail',
      toEmail: 'final@goodpets.example',
      status: 'PENDING',
      attempts: 0,
      encryptedPayload: outboxMod.encryptTokenPayload('123456'),
    });
    const verifWorker = loadTsModule('src/inngest/functions/send-verification-email.ts', {
      '@/lib/prisma': db,
      '@/lib/outbox': outboxMod,
      '@/lib/email': emailMod,
      '@/inngest/client': { inngest: { createFunction: (_c, h) => h } },
    });
    const suppressedRes = await verifWorker.processOutboxVerificationEmail('obx_ord_test', {
      transporter: mockTransporter,
    });
    assert.strictEqual(suppressedRes.status, 'SKIPPED');
    assert.strictEqual(suppressedRes.reason, 'ACCOUNT_LOCKED');
    assert.strictEqual(sentPayloads.length, 1, 'Ordinary worker must still send 0 emails');

    // Verify Inngest route registers the new deletion confirmation function (count = 6)
    let registeredFns = [];
    loadTsModule('src/app/api/inngest/route.ts', {
      inngest: { next: {} },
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
    assert.ok(registeredFns.some((f) => f.id === 'send-account-deletion-confirmation'));
    assert.ok(registeredFns.some((f) => f.id === 'purge-deleted-accounts'));
  });

  // 12. Sequential / concurrent-style deletion + late Paystack webhook keeps payment ledger safe
  await test('12. Deletion followed by late Paystack webhook preserves Payment as SUCCEEDED and flags NEEDS_ATTENTION without re-allocating capacity', async () => {
    const db = createMockDb({
      users: [
        {
          id: 'cust_race',
          email: 'race@goodpets.example',
          name: 'Tunde',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      capacityUnits: [{ id: 'cu_r1', capacity: 2, reserved: 1 }],
      bookings: [
        { id: 'bk_r1', customerId: 'cust_race', status: 'PENDING_PAYMENT', reference: 'GP-RACE02', totalKobo: 1500000 },
      ],
      bookingUnits: [{ id: 'bu_r1', bookingId: 'bk_r1', capacityUnitId: 'cu_r1', releasedAt: null }],
      payments: [
        { id: 'pay_r1', bookingId: 'bk_r1', reference: 'PAY-GP-RACE02-1111', status: 'INITIATED', amountKobo: 1500000 },
      ],
    });

    const { authMod, serviceMod } = loadStageBModules(db);
    const paymentsMod = loadTsModule('src/lib/payments.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
      '@/lib/capacity': { releaseExpiredHolds: async () => 0 },
      '@/lib/paystack': {
        initializePaystackTransaction: async () => ({}),
        verifyPaystackTransaction: async () => ({ data: {} }),
      },
    });

    // Deletion executes -> expires unpaid hold, releases capacity, keeps Payment INITIATED for reconciliation
    const delRes = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_race',
      actorId: 'cust_race',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      db,
    });
    assert.strictEqual(delRes.releasedBookingsCount, 1);
    assert.strictEqual(db._state.capacityUnits.get('cu_r1').reserved, 0);
    assert.strictEqual(db._state.payments.get('pay_r1').status, 'INITIATED');

    // Late Paystack webhook arrives -> reconciles funds to SUCCEEDED, sets NEEDS_ATTENTION, leaves reserved at 0
    const payRes = await paymentsMod.confirmBookingPayment('PAY-GP-RACE02-1111', {
      verifiedData: {
        id: 55501,
        status: 'success',
        currency: 'NGN',
        amount: 1500000,
        channel: 'card',
        gateway_response: 'Approved',
      },
    });
    assert.strictEqual(payRes.success, true);
    assert.strictEqual(payRes.status, 'NEEDS_ATTENTION');
    assert.strictEqual(db._state.payments.get('pay_r1').status, 'SUCCEEDED');
    assert.strictEqual(db._state.bookings.get('bk_r1').status, 'NEEDS_ATTENTION');
    assert.strictEqual(db._state.capacityUnits.get('cu_r1').reserved, 0);
  });

  // 13. Two overlapping confirmation-email workers: mutually exclusive in-flight lease & single SMTP send
  await test('13. Overlapping confirmation-email workers (including Inngest timeout fallback race) send SMTP exactly once', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const db = createMockDb({
      users: [
        {
          id: 'cust_eml_race',
          email: 'race-mail@goodpets.example',
          name: 'Kemi',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: new Date('2027-01-06T12:00:00.000Z'),
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 2,
        },
      ],
    });
    const createdLog = await db.emailLog.create({
      data: {
        dedupeKey: 'account-deletion-confirmation:cust_eml_race:2026-12-07T12:00:00.000Z',
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: 'race-mail@goodpets.example',
        userId: 'cust_eml_race',
        bookingId: null,
        status: 'PENDING',
        attempts: 0,
      },
    });

    let releaseSmtp;
    let smtpStarted;
    const smtpStartedPromise = new Promise((r) => { smtpStarted = r; });
    const smtpGatePromise = new Promise((r) => { releaseSmtp = r; });
    const sentPayloads = [];

    const pausedTransporter = {
      sendMail: async (mail) => {
        sentPayloads.push(mail);
        smtpStarted();
        await smtpGatePromise;
        return { messageId: 'single-flight-001' };
      },
    };

    const { deletionEmailWorker } = loadStageBModules(db);

    // Worker 1 starts delivery and pauses mid-SMTP while holding the in-flight lease
    const worker1Promise = deletionEmailWorker.processAccountDeletionEmailLog(createdLog.id, {
      transporter: pausedTransporter,
      db,
      now: fixedNow,
    });

    await smtpStartedPromise;

    // Verify in-flight lease marker exists and blocks Worker 2 (simulating Inngest executing after caller timeout)
    const inFlightRec = db._state.emailLogs.get(createdLog.id);
    assert.ok(inFlightRec.lastError && inFlightRec.lastError.startsWith('__IN_FLIGHT__:'));

    const worker2Res = await deletionEmailWorker.processAccountDeletionEmailLog(createdLog.id, {
      transporter: {
        sendMail: async (mail) => {
          sentPayloads.push(mail);
          return { messageId: 'duplicate-should-never-send' };
        },
      },
      db,
      now: new Date(fixedNow.getTime() + 1000),
    });

    assert.strictEqual(worker2Res.success, false);
    assert.strictEqual(worker2Res.status, 'SKIPPED');
    assert.strictEqual(worker2Res.reason, 'ALREADY_PROCESSING');
    assert.strictEqual(worker2Res.retryable, true);
    assert.strictEqual(sentPayloads.length, 1, 'Second worker must NOT send while Worker 1 is in-flight');

    // Finish Worker 1 SMTP
    releaseSmtp();
    const worker1Res = await worker1Promise;
    assert.strictEqual(worker1Res.success, true);
    assert.strictEqual(worker1Res.status, 'SENT');
    assert.strictEqual(sentPayloads.length, 1);

    const finalRec = db._state.emailLogs.get(createdLog.id);
    assert.strictEqual(finalRec.status, 'SENT');
    assert.strictEqual(finalRec.lastError, null);
    assert.strictEqual(finalRec.attempts, 1);

    // Expired lease recovery (> 5m) lets another worker recover an abandoned in-flight EmailLog
    const abandonedLog = await db.emailLog.create({
      data: {
        dedupeKey: 'account-deletion-confirmation:cust_eml_race:abandoned',
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: 'race-mail@goodpets.example',
        userId: 'cust_eml_race',
        bookingId: null,
        status: 'PENDING',
        attempts: 1,
        lastError: `__IN_FLIGHT__:${new Date(fixedNow.getTime() + 5 * 60 * 1000).toISOString()}:dead-worker`,
      },
    });
    const recoveredRes = await deletionEmailWorker.processAccountDeletionEmailLog(abandonedLog.id, {
      transporter: {
        sendMail: async (mail) => {
          sentPayloads.push(mail);
          return { messageId: 'recovered-002' };
        },
      },
      db,
      now: new Date(fixedNow.getTime() + 6 * 60 * 1000),
    });
    assert.strictEqual(recoveredRes.success, true);
    assert.strictEqual(recoveredRes.status, 'SENT');
    assert.strictEqual(db._state.emailLogs.get(abandonedLog.id).attempts, 2);
  });

  // 14. Concurrent booking creation vs account deletion (both lock interleavings)
  await test('14. Concurrent createBookingWithCapacityHold and requestAccountDeletion serialize cleanly on User lock', async () => {
    // Interleaving A: Booking acquires User FOR SHARE first while deletion waits on User FOR UPDATE
    {
      let bookingLockSignal;
      const bookingHasLock = new Promise((r) => { bookingLockSignal = r; });
      const db = createMockDb({
        users: [
          {
            id: 'cust_conc_a',
            email: 'ca@goodpets.example',
            name: 'Ayo',
            role: 'CUSTOMER',
            isActive: true,
            deletionRequestedAt: null,
            scheduledPurgeAt: null,
            anonymizedAt: null,
            passwordHash,
            sessionVersion: 1,
          },
        ],
        pets: [{ id: 'pet_a', ownerId: 'cust_conc_a', name: 'Rex', species: 'DOG', weightKg: 12, archivedAt: null }],
        serviceConfigs: [{ serviceType: 'GROOMING', defaultCapacity: 2 }],
        hooks: {
          onUserLockAcquired: async ({ mode }) => {
            if (mode === 'SHARE') {
              bookingLockSignal();
              await new Promise((r) => setTimeout(r, 20));
            }
          },
        },
      });

      const { authMod, serviceMod } = loadStageBModules(db);
      const capacityMod = loadTsModule('src/lib/capacity.ts', {
        '@/lib/prisma': db,
        '@/lib/auth': authMod,
        '@/lib/pricing-server': { calculateBookingPriceFromDb: async () => ({ unitPriceKobo: 500000, totalKobo: 500000 }) },
        '@/lib/dates': {
          GROOMING_SLOTS: [{ slotCode: '09:00', label: '09:00 AM' }],
          getEarliestServiceDateLagos: () => '2027-01-01',
          isValidDateString: () => true,
          getDatesInRange: (s) => [s],
          countDaycareDays: () => 1,
          countBoardingNights: () => 1,
        },
      });

      const bookingPromise = capacityMod.createBookingWithCapacityHold({
        customerId: 'cust_conc_a',
        idempotencyKey: 'idem-a-1',
        petId: 'pet_a',
        serviceType: 'GROOMING',
        groomingPackage: 'BASIC',
        groomingDate: '2027-02-10',
        groomingSlot: '09:00',
      });

      await bookingHasLock;

      const delPromise = serviceMod.requestAccountDeletion({
        targetUserId: 'cust_conc_a',
        actorId: 'cust_conc_a',
        actorRole: 'CUSTOMER',
        currentPassword: 'CustomerPass123!',
        confirmation: 'DELETE',
        now: new Date('2026-12-07T12:00:00.000Z'),
        db,
      });

      const [bkRes, delRes] = await Promise.all([bookingPromise, delPromise]);
      assert.ok(bkRes.booking.id);
      assert.strictEqual(delRes.releasedBookingsCount, 1, 'Deletion must see and expire newly committed booking');
      assert.strictEqual(db._state.bookings.get(bkRes.booking.id).status, 'EXPIRED');
      const cu = [...db._state.capacityUnits.values()][0];
      assert.strictEqual(cu.reserved, 0, 'No orphaned reserved capacity may remain');
      assert.ok(db._state.lockCalls.some((c) => c.sql.includes('FROM "User"') && c.sql.includes('FOR SHARE')));
    }

    // Interleaving B: Deletion acquires User FOR UPDATE first while booking creation waits on User FOR SHARE
    {
      let delLockSignal;
      const delHasLock = new Promise((r) => { delLockSignal = r; });
      const db = createMockDb({
        users: [
          {
            id: 'cust_conc_b',
            email: 'cb@goodpets.example',
            name: 'Bisi',
            role: 'CUSTOMER',
            isActive: true,
            deletionRequestedAt: null,
            scheduledPurgeAt: null,
            anonymizedAt: null,
            passwordHash,
            sessionVersion: 1,
          },
        ],
        pets: [{ id: 'pet_b', ownerId: 'cust_conc_b', name: 'Luna', species: 'DOG', weightKg: 8, archivedAt: null }],
        serviceConfigs: [{ serviceType: 'GROOMING', defaultCapacity: 2 }],
        hooks: {
          onUserLockAcquired: async ({ mode }) => {
            if (mode === 'UPDATE') {
              delLockSignal();
              await new Promise((r) => setTimeout(r, 20));
            }
          },
        },
      });

      const { authMod, serviceMod } = loadStageBModules(db);
      const capacityMod = loadTsModule('src/lib/capacity.ts', {
        '@/lib/prisma': db,
        '@/lib/auth': authMod,
        '@/lib/pricing-server': { calculateBookingPriceFromDb: async () => ({ unitPriceKobo: 500000, totalKobo: 500000 }) },
        '@/lib/dates': {
          GROOMING_SLOTS: [{ slotCode: '09:00', label: '09:00 AM' }],
          getEarliestServiceDateLagos: () => '2027-01-01',
          isValidDateString: () => true,
          getDatesInRange: (s) => [s],
          countDaycareDays: () => 1,
          countBoardingNights: () => 1,
        },
      });

      const delPromise = serviceMod.requestAccountDeletion({
        targetUserId: 'cust_conc_b',
        actorId: 'cust_conc_b',
        actorRole: 'CUSTOMER',
        currentPassword: 'CustomerPass123!',
        confirmation: 'DELETE',
        now: new Date('2026-12-07T12:00:00.000Z'),
        db,
      });

      await delHasLock;

      const bookingPromise = capacityMod.createBookingWithCapacityHold({
        customerId: 'cust_conc_b',
        idempotencyKey: 'idem-b-1',
        petId: 'pet_b',
        serviceType: 'GROOMING',
        groomingPackage: 'BASIC',
        groomingDate: '2027-02-10',
        groomingSlot: '09:00',
      });

      const [delSettled, bkSettled] = await Promise.allSettled([delPromise, bookingPromise]);
      assert.strictEqual(delSettled.status, 'fulfilled');
      assert.strictEqual(bkSettled.status, 'rejected');
      assert.strictEqual(bkSettled.reason.statusCode, 403);
      assert.strictEqual(bkSettled.reason.code, 'ACCOUNT_LOCKED');
      assert.strictEqual(db._state.bookings.size, 0, 'Locked customer must not create a booking');
      assert.strictEqual(db._state.capacityUnits.size, 0, 'Locked customer must not touch CapacityUnit');
    }
  });

  // 15. Concurrent lazy capacity expiry sweep and account deletion never double-decrement CapacityUnit.reserved
  await test('15. Concurrent lazy expiry sweep in createBookingWithCapacityHold and requestAccountDeletion never double-decrements capacity', async () => {
    const unitDate = new Date('2027-02-15T00:00:00.000Z');
    const pastHold = new Date('2026-12-01T10:00:00.000Z');
    let expiredScanDone;
    const expiredScanPromise = new Promise((r) => { expiredScanDone = r; });
    let releaseSweep;
    const sweepGatePromise = new Promise((r) => { releaseSweep = r; });

    const db = createMockDb({
      users: [
        {
          id: 'cust_del_exp',
          email: 'delexp@goodpets.example',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
        {
          id: 'cust_book_exp',
          email: 'bookexp@goodpets.example',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      pets: [{ id: 'pet_other', ownerId: 'cust_book_exp', name: 'Milo', species: 'DOG', weightKg: 10, archivedAt: null }],
      serviceConfigs: [{ serviceType: 'GROOMING', defaultCapacity: 5 }],
      capacityUnits: [
        { id: 'cu_shared', serviceType: 'GROOMING', serviceDate: unitDate, slotCode: '09:00', capacity: 5, reserved: 2 },
      ],
      bookings: [
        // 1 active CONFIRMED booking on cu_shared (reserved = 1) + 1 expired PENDING_PAYMENT on cu_shared (reserved = 1) => total reserved = 2
        { id: 'bk_active_other', customerId: 'cust_book_exp', petId: 'pet_existing', status: 'CONFIRMED', reference: 'GP-ACT01', startDate: new Date('2027-02-15T00:00:00Z'), endDate: new Date('2027-02-15T00:00:00Z'), totalKobo: 500000 },
        { id: 'bk_expired_del', customerId: 'cust_del_exp', status: 'PENDING_PAYMENT', holdExpiresAt: pastHold, reference: 'GP-EXP01', totalKobo: 500000 },
      ],
      bookingUnits: [
        { id: 'bu_active', bookingId: 'bk_active_other', capacityUnitId: 'cu_shared', releasedAt: null },
        { id: 'bu_exp_shared', bookingId: 'bk_expired_del', capacityUnitId: 'cu_shared', releasedAt: null },
      ],
      hooks: {
        onAfterExpiredUnitFindMany: async () => {
          // Pause lazy expiry sweep right after selecting expiredUnits so deletion races in and releases bu_exp_shared first
          expiredScanDone();
          await sweepGatePromise;
        },
      },
    });

    const { authMod, serviceMod } = loadStageBModules(db);
    const capacityMod = loadTsModule('src/lib/capacity.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
      '@/lib/pricing-server': { calculateBookingPriceFromDb: async () => ({ unitPriceKobo: 500000, totalKobo: 500000 }) },
      '@/lib/dates': {
        GROOMING_SLOTS: [{ slotCode: '09:00', label: '09:00 AM' }],
        getEarliestServiceDateLagos: () => '2027-01-01',
        isValidDateString: () => true,
        getDatesInRange: (s) => [s],
        countDaycareDays: () => 1,
        countBoardingNights: () => 1,
      },
    });

    const bookingPromise = capacityMod.createBookingWithCapacityHold({
      customerId: 'cust_book_exp',
      idempotencyKey: 'idem-shared-1',
      petId: 'pet_other',
      serviceType: 'GROOMING',
      groomingPackage: 'BASIC',
      groomingDate: '2027-02-15',
      groomingSlot: '09:00',
    });

    await expiredScanPromise;

    await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_del_exp',
      actorId: 'cust_del_exp',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      now: new Date('2026-12-07T12:00:00.000Z'),
      db,
    });

    releaseSweep();
    await bookingPromise;

    // Initial reserved (2) - expired unit released once (1) + new booking (1) = exactly 2!
    assert.strictEqual(db._state.capacityUnits.get('cu_shared').reserved, 2);
    assert.ok(db._state.bookingUnits.get('bu_exp_shared').releasedAt instanceof Date);
    assert.strictEqual(db._state.bookings.get('bk_expired_del').status, 'EXPIRED');
  });

  // 16. Transaction rollback preserves all user, session, token, outbox, booking & capacity state on late failure
  await test('16. Mid-transaction failure rolls back every deletion mutation cleanly without dispatching emails', async () => {
    const db = createMockDb({
      users: [
        {
          id: 'cust_rb',
          email: 'rb@goodpets.example',
          name: 'Damilola',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      sessions: [{ id: 's_rb', userId: 'cust_rb', tokenHash: 'h_rb', sessionVersion: 1, expiresAt: new Date('2027-01-01T00:00:00Z') }],
      authTokens: [{ id: 'at_rb', userId: 'cust_rb', purpose: 'PASSWORD_RESET' }],
      emailOutbox: [{ id: 'obx_rb', userId: 'cust_rb', status: 'PENDING', encryptedPayload: 'enc' }],
      capacityUnits: [{ id: 'cu_rb', capacity: 3, reserved: 2 }],
      bookings: [{ id: 'bk_rb', customerId: 'cust_rb', status: 'PENDING_PAYMENT', reference: 'GP-RB01', totalKobo: 500000 }],
      bookingUnits: [{ id: 'bu_rb', bookingId: 'bk_rb', capacityUnitId: 'cu_rb', releasedAt: null }],
      hooks: {
        rollbackOnError: true,
        failOnEmailLogCreate: 'Simulated database constraint error on final transaction step',
      },
    });

    const { serviceMod, mockInngest } = loadStageBModules(db);

    await assert.rejects(
      () =>
        serviceMod.requestAccountDeletion({
          targetUserId: 'cust_rb',
          actorId: 'cust_rb',
          actorRole: 'CUSTOMER',
          currentPassword: 'CustomerPass123!',
          confirmation: 'DELETE',
          now: new Date('2026-12-07T12:00:00.000Z'),
          db,
        }),
      /Simulated database constraint error/
    );

    const user = db._state.users.get('cust_rb');
    assert.strictEqual(user.isActive, true);
    assert.strictEqual(user.deletionRequestedAt, null);
    assert.strictEqual(user.scheduledPurgeAt, null);
    assert.strictEqual(user.sessionVersion, 1);
    assert.strictEqual(db._state.sessions.size, 1);
    assert.strictEqual(db._state.authTokens.size, 1);
    assert.strictEqual(db._state.emailOutbox.size, 1);
    assert.strictEqual(db._state.bookings.get('bk_rb').status, 'PENDING_PAYMENT');
    assert.strictEqual(db._state.bookingUnits.get('bu_rb').releasedAt, null);
    assert.strictEqual(db._state.capacityUnits.get('cu_rb').reserved, 2);
    assert.strictEqual(db._state.auditEvents.length, 0);
    assert.strictEqual(db._state.emailLogs.size, 0);
    assert.strictEqual(mockInngest.events.length, 0);
  });

  // 17. Email retries, max-attempt exhaustion, allowlist non-retryable failure, and anonymisation skip
  await test('17. Email worker handles transient retries, retry recovery, exhaustion at 4 attempts, allowlist block, and anonymisation skip', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const db = createMockDb({
      users: [
        {
          id: 'cust_ret',
          email: 'retry@goodpets.example',
          name: 'Seyi',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: new Date('2027-01-06T12:00:00.000Z'),
          anonymizedAt: null,
        },
        {
          id: 'cust_anon',
          email: 'anonymized@invalid',
          name: 'Deleted User',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: new Date('2027-01-06T12:00:00.000Z'),
          anonymizedAt: new Date('2027-01-06T12:05:00.000Z'),
        },
      ],
    });

    const { deletionEmailWorker } = loadStageBModules(db);

    // 17a. Transient failure -> FAILED, attempts = 1, retryable = true -> retry succeeds -> SENT, lastError = null
    const logRetry = await db.emailLog.create({
      data: {
        dedupeKey: 'del-retry-1',
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: 'retry@goodpets.example',
        userId: 'cust_ret',
        status: 'PENDING',
        attempts: 0,
      },
    });
    const transientRes = await deletionEmailWorker.processAccountDeletionEmailLog(logRetry.id, {
      transporter: { sendMail: async () => { const e = new Error('Temporary SMTP timeout'); e.code = 'ETIMEDOUT'; throw e; } },
      db,
      now: fixedNow,
    });
    assert.strictEqual(transientRes.success, false);
    assert.strictEqual(transientRes.status, 'FAILED');
    assert.strictEqual(transientRes.retryable, true);
    assert.strictEqual(transientRes.delayMs, 60000);
    assert.strictEqual(db._state.emailLogs.get(logRetry.id).status, 'FAILED');
    assert.strictEqual(db._state.emailLogs.get(logRetry.id).attempts, 1);

    const recovered = await deletionEmailWorker.processAccountDeletionEmailLog(logRetry.id, {
      transporter: { sendMail: async () => ({ messageId: 'retry-ok-1' }) },
      db,
      now: new Date(fixedNow.getTime() + 61000),
    });
    assert.strictEqual(recovered.success, true);
    assert.strictEqual(recovered.status, 'SENT');
    assert.strictEqual(db._state.emailLogs.get(logRetry.id).attempts, 2);
    assert.strictEqual(db._state.emailLogs.get(logRetry.id).lastError, null);

    // 17b. Exhaustion at MAX_EMAIL_LOG_ATTEMPTS = 4 -> Inngest NonRetriableError
    const logExhaust = await db.emailLog.create({
      data: {
        dedupeKey: 'del-exhaust-1',
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: 'retry@goodpets.example',
        userId: 'cust_ret',
        status: 'FAILED',
        attempts: 3,
        lastError: 'Previous transient error',
      },
    });
    const fourthFail = await deletionEmailWorker.processAccountDeletionEmailLog(logExhaust.id, {
      transporter: { sendMail: async () => { const e = new Error('SMTP still down'); e.code = 'ECONNREFUSED'; throw e; } },
      db,
      now: fixedNow,
    });
    assert.strictEqual(fourthFail.status, 'FAILED');
    assert.strictEqual(fourthFail.attempts, 4);
    assert.strictEqual(fourthFail.retryable, false);

    const fifthBlocked = await deletionEmailWorker.processAccountDeletionEmailLog(logExhaust.id, {
      transporter: { sendMail: async () => { throw new Error('Should not invoke SMTP after max attempts'); } },
      db,
      now: fixedNow,
    });
    assert.strictEqual(fifthBlocked.status, 'FAILED');
    assert.strictEqual(fifthBlocked.retryable, false);

    // 17c. Non-production EMAIL_ALLOWLIST block is permanent (non-retryable)
    const prevAllowlist = process.env.EMAIL_ALLOWLIST;
    process.env.EMAIL_ALLOWLIST = 'only-allowed@goodpets.ng';
    try {
      const blockedLog = await db.emailLog.create({
        data: {
          dedupeKey: 'del-allowlist-1',
          template: 'ACCOUNT_DELETION_CONFIRMATION',
          toEmail: 'retry@goodpets.example',
          userId: 'cust_ret',
          status: 'PENDING',
          attempts: 0,
        },
      });
      const allowRes = await deletionEmailWorker.processAccountDeletionEmailLog(blockedLog.id, {
        transporter: { sendMail: async () => ({ messageId: 'nope' }) },
        db,
        now: fixedNow,
      });
      assert.strictEqual(allowRes.status, 'FAILED');
      assert.strictEqual(allowRes.retryable, false);
    } finally {
      process.env.EMAIL_ALLOWLIST = prevAllowlist;
    }

    // 17d. Anonymized user is skipped safely without sending SMTP
    const anonLog = await db.emailLog.create({
      data: {
        dedupeKey: 'del-anon-1',
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: 'anonymized@invalid',
        userId: 'cust_anon',
        status: 'PENDING',
        attempts: 0,
      },
    });
    let anonSmtpCalled = false;
    const anonRes = await deletionEmailWorker.processAccountDeletionEmailLog(anonLog.id, {
      transporter: { sendMail: async () => { anonSmtpCalled = true; return { messageId: 'nope' }; } },
      db,
      now: fixedNow,
    });
    assert.strictEqual(anonRes.success, true);
    assert.strictEqual(anonRes.status, 'SKIPPED');
    assert.strictEqual(anonRes.reason, 'ACCOUNT_ANONYMIZED');
    assert.strictEqual(anonSmtpCalled, false);
  });

  // 18. Active slow SMTP send outliving the original lease duration renews its lease and blocks concurrent workers
  await test('18. Active SMTP delivery beyond original lease duration renews lease via heartbeat and prevents duplicate send', async () => {
    const baseMs = Date.parse('2026-12-07T12:00:00.000Z');
    let simulatedNowMs = baseMs;
    const db = createMockDb({
      users: [
        {
          id: 'cust_slow_smtp',
          email: 'slow@goodpets.example',
          name: 'Tari',
          role: 'CUSTOMER',
          isActive: false,
          deletionRequestedAt: new Date(baseMs),
          scheduledPurgeAt: new Date('2027-01-06T12:00:00.000Z'),
          anonymizedAt: null,
        },
      ],
    });
    const slowLog = await db.emailLog.create({
      data: {
        dedupeKey: 'del-slow-smtp-1',
        template: 'ACCOUNT_DELETION_CONFIRMATION',
        toEmail: 'slow@goodpets.example',
        userId: 'cust_slow_smtp',
        status: 'PENDING',
        attempts: 0,
      },
    });

    const { deletionEmailWorker } = loadStageBModules(db);
    let smtpStarted;
    const smtpStartedPromise = new Promise((r) => { smtpStarted = r; });
    let finishSmtp;
    const finishSmtpPromise = new Promise((r) => { finishSmtp = r; });
    let sendCount = 0;

    // Initial lease is 80ms; heartbeat renews every 20ms using simulatedNowMs
    const worker1Promise = deletionEmailWorker.processAccountDeletionEmailLog(slowLog.id, {
      db,
      now: new Date(baseMs),
      getNow: () => new Date(simulatedNowMs),
      leaseMs: 80,
      leaseRenewIntervalMs: 20,
      transporter: {
        sendMail: async () => {
          sendCount++;
          smtpStarted();
          await finishSmtpPromise;
          return { messageId: 'slow-send-ok' };
        },
      },
    });

    await smtpStartedPromise;
    const initialLease = deletionEmailWorker.parseInFlightLease(db._state.emailLogs.get(slowLog.id).lastError);
    assert.ok(initialLease);
    assert.strictEqual(initialLease.expiresAt.getTime(), baseMs + 80);

    // Advance simulated clock PAST the original 80ms lease expiry (+100ms) while Worker 1 is still sending
    simulatedNowMs = baseMs + 100;
    await new Promise((r) => setTimeout(r, 60)); // allow heartbeat interval ticks to renew lease

    const renewedLease = deletionEmailWorker.parseInFlightLease(db._state.emailLogs.get(slowLog.id).lastError);
    assert.ok(renewedLease);
    assert.strictEqual(renewedLease.claimId, initialLease.claimId, 'Heartbeat must keep same claimId');
    assert.strictEqual(renewedLease.expiresAt.getTime(), baseMs + 180, 'Heartbeat must extend lease deadline');

    // Concurrent Worker 2 runs at baseMs + 100ms (after original expiry, while active send is still running)
    const worker2Res = await deletionEmailWorker.processAccountDeletionEmailLog(slowLog.id, {
      db,
      now: new Date(baseMs + 100),
      transporter: {
        sendMail: async () => {
          sendCount++;
          return { messageId: 'duplicate-after-original-lease' };
        },
      },
    });
    assert.strictEqual(worker2Res.success, false);
    assert.strictEqual(worker2Res.status, 'SKIPPED');
    assert.strictEqual(worker2Res.reason, 'ALREADY_PROCESSING');
    assert.strictEqual(sendCount, 1, 'Second worker must NOT send even past original lease duration');

    finishSmtp();
    const worker1Res = await worker1Promise;
    assert.strictEqual(worker1Res.success, true);
    assert.strictEqual(worker1Res.status, 'SENT');
    assert.strictEqual(sendCount, 1);
    assert.strictEqual(db._state.emailLogs.get(slowLog.id).lastError, null);
  });

  // 19. releaseExpiredHolds() overlapping with requestAccountDeletion() never double-decrements CapacityUnit.reserved
  await test('19. releaseExpiredHolds overlapping with requestAccountDeletion claims releasedAt IS NULL safely without double decrement', async () => {
    const unitDate = new Date('2027-02-20T00:00:00.000Z');
    const pastHold = new Date('2026-12-01T10:00:00.000Z');
    let rootScanDone;
    const rootScanPromise = new Promise((r) => { rootScanDone = r; });
    let releaseSweepGate;
    const sweepGatePromise = new Promise((r) => { releaseSweepGate = r; });

    const db = createMockDb({
      users: [
        {
          id: 'cust_rel_overlap',
          email: 'reloverlap@goodpets.example',
          role: 'CUSTOMER',
          isActive: true,
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      capacityUnits: [
        { id: 'cu_rel_1', serviceType: 'GROOMING', serviceDate: unitDate, slotCode: '09:00', capacity: 5, reserved: 2 },
      ],
      bookings: [
        // 1 active CONFIRMED + 1 expired PENDING_PAYMENT => total reserved = 2
        { id: 'bk_rel_conf', customerId: 'cust_other', status: 'CONFIRMED', reference: 'GP-RCF1', totalKobo: 500000 },
        { id: 'bk_rel_exp', customerId: 'cust_rel_overlap', status: 'PENDING_PAYMENT', holdExpiresAt: pastHold, reference: 'GP-REX1', totalKobo: 500000 },
      ],
      bookingUnits: [
        { id: 'bu_rel_conf', bookingId: 'bk_rel_conf', capacityUnitId: 'cu_rel_1', releasedAt: null },
        { id: 'bu_rel_exp', bookingId: 'bk_rel_exp', capacityUnitId: 'cu_rel_1', releasedAt: null },
      ],
      hooks: {
        onAfterRootExpiredUnitFindMany: async () => {
          rootScanDone();
          await sweepGatePromise;
        },
      },
    });

    const { authMod, serviceMod } = loadStageBModules(db);
    const capacityMod = loadTsModule('src/lib/capacity.ts', {
      '@/lib/prisma': db,
      '@/lib/auth': authMod,
      '@/lib/pricing-server': { calculateBookingPriceFromDb: async () => ({ unitPriceKobo: 500000, totalKobo: 500000 }) },
      '@/lib/dates': {
        GROOMING_SLOTS: [{ slotCode: '09:00', label: '09:00 AM' }],
        getEarliestServiceDateLagos: () => '2027-01-01',
        isValidDateString: () => true,
        getDatesInRange: (s) => [s],
        countDaycareDays: () => 1,
        countBoardingNights: () => 1,
      },
    });

    const sweepPromise = capacityMod.releaseExpiredHolds();
    await rootScanPromise;

    // Concurrent account deletion runs and releases bu_rel_exp first (reserved: 2 -> 1)
    const delRes = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_rel_overlap',
      actorId: 'cust_rel_overlap',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      now: new Date('2026-12-07T12:00:00.000Z'),
      db,
    });
    assert.strictEqual(delRes.releasedCapacityUnitsCount, 1);

    // Resume releaseExpiredHolds() -> must claim 0 rows and leave reserved strictly at 1 (active CONFIRMED unit)
    releaseSweepGate();
    const releasedByBatch = await sweepPromise;
    assert.strictEqual(releasedByBatch, 0, 'Already-released unit must not be claimed again by releaseExpiredHolds');
    assert.strictEqual(db._state.capacityUnits.get('cu_rel_1').reserved, 1, 'Capacity must not double-decrement');
  });

  // 20. Restore pending deletion during grace period cancels deletion and reactivates account
  await test('20. Restore pending deletion during grace period cancels deletion and reactivates account', async () => {
    const rawSess = crypto.randomBytes(32).toString('base64url');
    const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
    const cookieRef = { token: rawSess };

    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const db = createMockDb({
      users: [
        {
          id: 'cust_restore',
          email: 'restore@goodpets.example',
          name: 'Restorable User',
          customerId: '3344',
          role: 'CUSTOMER',
          isActive: true,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
      sessions: [
        {
          id: 's_restore',
          userId: 'cust_restore',
          tokenHash: hashToken(rawSess),
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 86400000),
          lastActiveAt: new Date(),
        },
      ],
    });

    const { authMod, serviceMod } = loadStageBModules(db, cookieRef);

    assert.ok((await authMod.requireUser()) !== null, 'Session active before deletion');

    const delRes = await serviceMod.requestAccountDeletion({
      targetUserId: 'cust_restore',
      actorId: 'cust_restore',
      actorRole: 'CUSTOMER',
      currentPassword: 'CustomerPass123!',
      confirmation: 'DELETE',
      now: fixedNow,
      db,
    });
    assert.strictEqual(delRes.success, true);
    assert.strictEqual(db._state.users.get('cust_restore').isActive, false);
    assert.strictEqual(db._state.sessions.size, 0, 'Sessions revoked after deletion request');
    assert.strictEqual(await authMod.requireUser(), null, 'requireUser rejects during pending deletion');

    const restoreTime = new Date('2026-12-15T00:00:00.000Z');
    const restoreRes = await serviceMod.restoreAccountDeletion({
      email: 'restore@goodpets.example',
      customerId: '3344',
      currentPassword: 'CustomerPass123!',
      now: restoreTime,
      db,
    });
    assert.strictEqual(restoreRes.success, true);
    assert.strictEqual(restoreRes.userId, 'cust_restore');
    assert.strictEqual(restoreRes.email, 'restore@goodpets.example');
    assert.strictEqual(restoreRes.customerId, '3344');
    assert.strictEqual(restoreRes.name, 'Restorable User');
    assert.strictEqual(
      restoreRes.sessionVersion,
      3,
      'sessionVersion incremented by deletion revocation (1->2) and restore (2->3)'
    );

    const restoredUser = db._state.users.get('cust_restore');
    assert.strictEqual(restoredUser.isActive, true, 'Account reactivated');
    assert.strictEqual(restoredUser.deletionRequestedAt, null, 'deletionRequestedAt cleared');
    assert.strictEqual(restoredUser.scheduledPurgeAt, null, 'scheduledPurgeAt cleared');
    assert.strictEqual(restoredUser.anonymizedAt, null, 'anonymizedAt remains null');
    assert.strictEqual(restoredUser.sessionVersion, 3, 'sessionVersion incremented in DB');

    assert.strictEqual(await authMod.requireUser(), null, 'Old session invalid after restore (sessionVersion changed)');
    cookieRef.token = rawSess;
    assert.strictEqual(await authMod.requireUser(), null, 'Old session cookie still invalid');

    assert.strictEqual(db._state.auditEvents.length, 2);
    const cancelAudit = db._state.auditEvents[1];
    assert.strictEqual(cancelAudit.action, 'ACCOUNT_DELETION_CANCELLED');
    const auditSerialized = JSON.stringify(cancelAudit);
    assert.ok(!auditSerialized.includes('restore@goodpets.example'), 'No email PII in audit');
    assert.ok(!auditSerialized.includes('Restorable User'), 'No name PII in audit');
  });

  // 21. Rejection of restoration after grace period expires
  await test('21. Rejection of restoration after grace period expires', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const purgeTime = new Date('2027-01-06T12:00:00.000Z');
    const restoreAfterExpiry = new Date('2027-01-10T00:00:00.000Z');

    const db = createMockDb({
      users: [
        {
          id: 'cust_expired_grace',
          email: 'expired@goodpets.example',
          name: 'Expired Grace',
          customerId: '5566',
          role: 'CUSTOMER',
          isActive: false,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: purgeTime,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 2,
        },
      ],
    });

    const { serviceMod } = loadStageBModules(db);

    await assert.rejects(
      () =>
        serviceMod.restoreAccountDeletion({
          email: 'expired@goodpets.example',
          customerId: '5566',
          currentPassword: 'CustomerPass123!',
          now: restoreAfterExpiry,
          db,
        }),
      (e) => e.statusCode === 410 && e.code === 'GRACE_PERIOD_EXPIRED'
    );

    const u = db._state.users.get('cust_expired_grace');
    assert.strictEqual(u.isActive, false);
    assert.strictEqual(u.deletionRequestedAt, fixedNow);
    assert.strictEqual(u.scheduledPurgeAt, purgeTime);
    assert.strictEqual(u.anonymizedAt, null);
    assert.strictEqual(db._state.auditEvents.length, 0);
  });

  // 22. Rejection of restoration once permanent purge has been claimed
  await test('22. Rejection of restoration once permanent purge has been claimed', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const purgeTime = new Date('2027-01-06T12:00:00.000Z');
    const anonymizedAt = new Date('2027-01-10T02:00:00.000Z');

    const db = createMockDb({
      users: [
        {
          id: 'cust_purged',
          email: 'purged@goodpets.example',
          name: 'Purged User',
          customerId: '7788',
          role: 'CUSTOMER',
          isActive: false,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: purgeTime,
          anonymizedAt: anonymizedAt,
          passwordHash: null,
          sessionVersion: 3,
        },
      ],
    });

    const { serviceMod } = loadStageBModules(db);

    await assert.rejects(
      () =>
        serviceMod.restoreAccountDeletion({
          email: 'purged@goodpets.example',
          customerId: '7788',
          currentPassword: 'CustomerPass123!',
          now: new Date('2027-01-05T00:00:00.000Z'),
          db,
        }),
      // A purged account has passwordHash = null, so identity cannot be proven and
      // INVALID_CREDENTIALS is returned before the anonymisation branch is reachable.
      // Both outcomes must reject permanently; no state may change.
      (e) =>
        (e.statusCode === 401 && e.code === 'INVALID_CREDENTIALS') ||
        (e.statusCode === 409 && e.code === 'ACCOUNT_ALREADY_PURGED')
    );

    const u = db._state.users.get('cust_purged');
    assert.strictEqual(u.anonymizedAt, anonymizedAt, 'Still anonymised after failed restore');
    assert.strictEqual(u.isActive, false);
    assert.strictEqual(db._state.auditEvents.length, 0);
  });

  // 23. Scheduled purge skipping restored accounts
  await test('23. Scheduled purge skipping restored accounts', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const purgeTime = new Date('2027-01-06T12:00:00.000Z');
    const now = new Date('2027-01-10T02:00:00.000Z');
    const restoreTime = new Date('2026-12-15T00:00:00.000Z');

    const db = createMockDb({
      users: [
        {
          id: 'cust_to_restore',
          email: 'restore-then-purge@goodpets.example',
          name: 'Restore Then Skip',
          customerId: '9900',
          role: 'CUSTOMER',
          isActive: false,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: purgeTime,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 2,
        },
        {
          id: 'cust_still_pending',
          email: 'still@goodpets.example',
          name: 'Still Pending',
          customerId: '9901',
          role: 'CUSTOMER',
          isActive: false,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: purgeTime,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 2,
        },
      ],
    });

    const { serviceMod } = loadStageBModules(db);

    const restoreRes = await serviceMod.restoreAccountDeletion({
      email: 'restore-then-purge@goodpets.example',
      customerId: '9900',
      currentPassword: 'CustomerPass123!',
      now: restoreTime,
      db,
    });
    assert.strictEqual(restoreRes.success, true);

    const batch = await serviceMod.purgeDeletedAccounts({ batchSize: 10, now, db });
    // Restore clears deletionRequestedAt/scheduledPurgeAt, so the candidate query
    // already excludes the restored account: it is never even selected for purge.
    assert.strictEqual(batch.candidatesCount, 1);
    assert.strictEqual(batch.purgedCount, 1);
    assert.deepStrictEqual(batch.purgedUserIds, ['cust_still_pending']);
    assert.deepStrictEqual(batch.skippedUserIds, []);

    const restoredUser = db._state.users.get('cust_to_restore');
    assert.strictEqual(restoredUser.isActive, true);
    assert.strictEqual(restoredUser.anonymizedAt, null, 'Restored account not anonymised');
    assert.strictEqual(restoredUser.deletionRequestedAt, null);
    assert.strictEqual(restoredUser.scheduledPurgeAt, null);

    const purgedUser = db._state.users.get('cust_still_pending');
    assert.strictEqual(purgedUser.anonymizedAt, now, 'Pending account anonymised');
  });

  // 24. Race condition between restoration and purge: exactly one succeeds
  await test('24. Race condition between restoration and purge: exactly one succeeds', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const purgeTime = new Date('2027-01-06T12:00:00.000Z');
    const now = new Date('2027-01-10T02:00:00.000Z');
    const restoreTime = new Date('2026-12-15T00:00:00.000Z');

    const db = createMockDb({
      users: [
        {
          id: 'cust_race',
          email: 'race@goodpets.example',
          name: 'Race User',
          customerId: '1122',
          role: 'CUSTOMER',
          isActive: false,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: purgeTime,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 2,
        },
      ],
      hooks: {
        onUserLocked: async () => {
          await new Promise((r) => setTimeout(r, 5));
        },
      },
    });

    const { serviceMod } = loadStageBModules(db);

    const [restoreResult, purgeResult] = await Promise.allSettled([
      serviceMod.restoreAccountDeletion({
        email: 'race@goodpets.example',
        customerId: '1122',
        currentPassword: 'CustomerPass123!',
        now: restoreTime,
        db,
      }),
      serviceMod.purgeDeletedAccount('cust_race', { now, db }),
    ]);

    const outcomes = [];
    if (restoreResult.status === 'fulfilled') outcomes.push({ op: 'restore', ok: true });
    else outcomes.push({ op: 'restore', ok: false, err: restoreResult.reason });
    if (purgeResult.status === 'fulfilled') outcomes.push({ op: 'purge', ok: purgeResult.value.outcome === 'PURGED' });
    else outcomes.push({ op: 'purge', ok: false, err: purgeResult.reason });

    const successCount = outcomes.filter((o) => o.ok).length;
    assert.strictEqual(successCount, 1, `Exactly one of restore/purge should succeed, got: ${JSON.stringify(outcomes)}`);

    const u = db._state.users.get('cust_race');
    if (restoreResult.status === 'fulfilled') {
      assert.strictEqual(u.isActive, true, 'Restore won: account active');
      assert.strictEqual(u.anonymizedAt, null, 'Restore won: not anonymised');
      assert.strictEqual(u.deletionRequestedAt, null, 'Restore won: deletion timestamps cleared');
      assert.strictEqual(u.scheduledPurgeAt, null, 'Restore won: purge timestamp cleared');
    } else {
      assert.strictEqual(u.anonymizedAt, now, 'Purge won: account anonymised');
      assert.strictEqual(u.isActive, false, 'Purge won: account inactive');
    }
  });

  // 25. Restoration rejects wrong credentials (wrong customer ID and wrong password)
  await test('25. Restoration rejects wrong credentials', async () => {
    const fixedNow = new Date('2026-12-07T12:00:00.000Z');
    const purgeTime = new Date('2027-01-06T12:00:00.000Z');
    const restoreTime = new Date('2026-12-15T00:00:00.000Z');

    const db = createMockDb({
      users: [
        {
          id: 'cust_creds',
          email: 'creds@goodpets.example',
          name: 'Creds User',
          customerId: '4455',
          role: 'CUSTOMER',
          isActive: false,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: fixedNow,
          scheduledPurgeAt: purgeTime,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 2,
        },
      ],
    });

    const { serviceMod } = loadStageBModules(db);

    await assert.rejects(
      () =>
        serviceMod.restoreAccountDeletion({
          email: 'creds@goodpets.example',
          customerId: '0000',
          currentPassword: 'CustomerPass123!',
          now: restoreTime,
          db,
        }),
      (e) => e.statusCode === 401 && e.code === 'INVALID_CREDENTIALS'
    );

    await assert.rejects(
      () =>
        serviceMod.restoreAccountDeletion({
          email: 'creds@goodpets.example',
          customerId: '4455',
          currentPassword: 'WrongPassword!',
          now: restoreTime,
          db,
        }),
      (e) => e.statusCode === 401 && e.code === 'INVALID_CREDENTIALS'
    );

    await assert.rejects(
      () =>
        serviceMod.restoreAccountDeletion({
          email: 'nobody@goodpets.example',
          customerId: '4455',
          currentPassword: 'CustomerPass123!',
          now: restoreTime,
          db,
        }),
      (e) => e.statusCode === 401 && e.code === 'INVALID_CREDENTIALS'
    );

    const u = db._state.users.get('cust_creds');
    assert.strictEqual(u.isActive, false);
    assert.strictEqual(u.deletionRequestedAt, fixedNow);
    assert.strictEqual(u.scheduledPurgeAt, purgeTime);
    assert.strictEqual(db._state.auditEvents.length, 0);
  });

  // 26. Restoration rejects when no pending deletion exists
  await test('26. Restoration rejects when no pending deletion exists', async () => {
    const db = createMockDb({
      users: [
        {
          id: 'cust_active',
          email: 'active@goodpets.example',
          name: 'Active User',
          customerId: '6677',
          role: 'CUSTOMER',
          isActive: true,
          emailVerified: new Date('2026-11-01T10:00:00Z'),
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          anonymizedAt: null,
          passwordHash,
          sessionVersion: 1,
        },
      ],
    });

    const { serviceMod } = loadStageBModules(db);

    await assert.rejects(
      () =>
        serviceMod.restoreAccountDeletion({
          email: 'active@goodpets.example',
          customerId: '6677',
          currentPassword: 'CustomerPass123!',
          now: new Date('2026-12-15T00:00:00.000Z'),
          db,
        }),
      (e) => e.statusCode === 409 && e.code === 'NO_PENDING_DELETION'
    );

    const u = db._state.users.get('cust_active');
    assert.strictEqual(u.isActive, true);
    assert.strictEqual(db._state.auditEvents.length, 0);
  });

  console.log(`\n=== Stage B Test Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Stage B test suite crashed:', err);
  process.exit(1);
});
