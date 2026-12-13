const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets Task 5 Step 7 - Scheduled Retention Cleanup Tests ===\n');

const ROOT = path.resolve(__dirname, '..');
const NOW = new Date('2026-12-13T00:00:00.000Z');
const OLD = new Date(NOW.getTime() - 200 * 86400000);
const RECENT = new Date(NOW.getTime() - 1000);
const FUTURE = new Date(NOW.getTime() + 10 * 86400000);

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
    if (Object.prototype.hasOwnProperty.call(customMocks, request)) return customMocks[request];
    if (request.startsWith('@/')) {
      const mapped = path.join('src', request.slice(2));
      for (const candidate of [
        path.resolve(ROOT, mapped + '.ts'),
        path.resolve(ROOT, mapped + '.tsx'),
        path.resolve(ROOT, mapped, 'index.ts'),
      ]) {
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

function byId(rows, id) {
  return rows.find((row) => row.id === id) || null;
}

function matchRelationValue(value, condition, db) {
  if (condition === undefined) return true;
  if (condition === null) return value === null;
  const target = condition.is === undefined ? condition : condition.is;
  if (target === null) return value === null;
  if (!value) return false;
  return matchWhere(value, target, db);
}

function matchWhere(record, where = {}, db) {
  if (!where || typeof where !== 'object') return true;
  if (where.AND && !where.AND.every((clause) => matchWhere(record, clause, db))) return false;
  if (where.OR && !where.OR.some((clause) => matchWhere(record, clause, db))) return false;

  for (const [key, condition] of Object.entries(where)) {
    if (key === 'AND' || key === 'OR') continue;

    if (key === 'booking') {
      if (!matchRelationValue(byId(db.bookings, record.bookingId), condition, db)) return false;
      continue;
    }
    if (key === 'customer') {
      if (!matchRelationValue(byId(db.users, record.customerId), condition, db)) return false;
      continue;
    }
    if (key === 'user') {
      if (!matchRelationValue(byId(db.users, record.userId), condition, db)) return false;
      continue;
    }
    if (key === 'owner') {
      if (!matchRelationValue(byId(db.users, record.ownerId), condition, db)) return false;
      continue;
    }
    if (key === 'bookings' && condition && condition.none !== undefined) {
      const related = db.bookings.filter((booking) =>
        record.role ? booking.customerId === record.id : booking.petId === record.id
      );
      if (related.some((booking) => matchWhere(booking, condition.none, db))) return false;
      continue;
    }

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
      for (const op of ['gte', 'gt', 'lte', 'lt']) {
        if (op in condition) {
          if (value == null) return false;
          const a = new Date(value).getTime();
          const b = new Date(condition[op]).getTime();
          if (op === 'gte' && !(a >= b)) return false;
          if (op === 'gt' && !(a > b)) return false;
          if (op === 'lte' && !(a <= b)) return false;
          if (op === 'lt' && !(a < b)) return false;
        }
      }
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
}

function makeModel(rows, db) {
  return {
    findMany: async ({ where, take, cursor, skip, orderBy }) => {
      let result = rows.filter((row) => matchWhere(row, where, db));
      if (orderBy?.id === 'asc') result = result.slice().sort((a, b) => a.id.localeCompare(b.id));
      if (cursor?.id) {
        const index = result.findIndex((row) => row.id === cursor.id);
        result = index >= 0 ? result.slice(index + (skip || 0)) : [];
      }
      return take ? result.slice(0, take).map((row) => ({ ...row })) : result.map((row) => ({ ...row }));
    },
    findFirst: async ({ where }) => {
      const row = rows.find((item) => matchWhere(item, where, db));
      return row ? { ...row } : null;
    },
    deleteMany: async ({ where }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matchWhere(rows[i], where, db)) rows.splice(i, 1);
      }
      return { count: before - rows.length };
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of rows) {
        if (!matchWhere(row, where, db)) continue;
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
  };
}

function createRetentionDb(seed) {
  const db = {
    users: (seed.users || []).map((row) => ({ ...row })),
    sessions: (seed.sessions || []).map((row) => ({ ...row })),
    authTokens: (seed.authTokens || []).map((row) => ({ ...row })),
    emailOutboxes: (seed.emailOutbox || []).map((row) => ({ ...row })),    rateLimits: (seed.rateLimits || []).map((row) => ({ ...row })),
    webhookEvents: (seed.webhookEvents || []).map((row) => ({ ...row })),
    conversations: (seed.conversations || []).map((row) => ({ ...row })),
    bookings: (seed.bookings || []).map((row) => ({ ...row })),
    pickupAuthorizations: (seed.pickupAuthorizations || []).map((row) => ({ ...row })),
    handoverEvents: (seed.handoverEvents || []).map((row) => ({ ...row })),
    supportRequests: (seed.supportRequests || []).map((row) => ({ ...row })),
    emailLogs: (seed.emailLogs || []).map((row) => ({ ...row })),
    pets: (seed.pets || []).map((row) => ({ ...row })),
    payments: (seed.payments || []).map((row) => ({ ...row })),
  };
  db.user = makeModel(db.users, db);
  db.session = makeModel(db.sessions, db);
  db.authToken = makeModel(db.authTokens, db);
  db.emailOutbox = makeModel(db.emailOutboxes, db);
  db.rateLimit = makeModel(db.rateLimits, db);
  db.webhookEvent = makeModel(db.webhookEvents, db);
  db.conversation = makeModel(db.conversations, db);
  db.booking = makeModel(db.bookings, db);
  db.pickupAuthorization = makeModel(db.pickupAuthorizations, db);
  db.handoverEvent = makeModel(db.handoverEvents, db);
  db.supportRequest = makeModel(db.supportRequests, db);
  db.emailLog = makeModel(db.emailLogs, db);
  db.pet = makeModel(db.pets, db);
  db.payment = makeModel(db.payments, db);
  return db;
}

function buildSeed() {
  const users = [
    { id: 'u_ok', role: 'CUSTOMER', emailVerified: OLD, createdAt: OLD, deletionRequestedAt: null, anonymizedAt: null, scheduledPurgeAt: null },
    { id: 'u_restorable', role: 'CUSTOMER', emailVerified: OLD, createdAt: OLD, deletionRequestedAt: OLD, anonymizedAt: null, scheduledPurgeAt: FUTURE },
    { id: 'u_anon', role: 'CUSTOMER', emailVerified: OLD, createdAt: OLD, deletionRequestedAt: OLD, anonymizedAt: OLD, scheduledPurgeAt: OLD },
    { id: 'u_unverified', role: 'CUSTOMER', email: 'stale@example.com', emailVerified: null, createdAt: OLD, deletionRequestedAt: null, anonymizedAt: null, scheduledPurgeAt: null },
    { id: 'u_unverified_booked', role: 'CUSTOMER', emailVerified: null, createdAt: OLD, deletionRequestedAt: null, anonymizedAt: null, scheduledPurgeAt: null },
  ];

  const bookings = [
    { id: 'b_done', customerId: 'u_ok', petId: 'pet_done', status: 'COMPLETED', endDate: OLD, petNameSnapshot: 'Bella Secret' },
    { id: 'b_active', customerId: 'u_ok', petId: 'pet_active', status: 'CONFIRMED', endDate: OLD, petNameSnapshot: 'Active Secret' },
    { id: 'b_future', customerId: 'u_ok', petId: 'pet_future', status: 'COMPLETED', endDate: FUTURE, petNameSnapshot: 'Future Secret' },
    { id: 'b_restorable', customerId: 'u_restorable', petId: 'pet_restorable', status: 'COMPLETED', endDate: OLD, petNameSnapshot: 'Keep Secret' },
    { id: 'b_pet_anon', customerId: 'u_anon', petId: 'pet_anon', status: 'COMPLETED', endDate: OLD, petNameSnapshot: 'Anon Pet Secret' },
    { id: 'b_pet_active', customerId: 'u_anon', petId: 'pet_hold', status: 'CONFIRMED', endDate: OLD, petNameSnapshot: 'Hold Pet Secret' },
    { id: 'b_unverified_booked', customerId: 'u_unverified_booked', petId: 'pet_unverified', status: 'COMPLETED', endDate: OLD, petNameSnapshot: 'Keep Unverified' },
  ];

  return {
    users,
    bookings,
    pets: [
      { id: 'pet_done', ownerId: 'u_ok', name: 'Bella' },
      { id: 'pet_active', ownerId: 'u_ok', name: 'Active' },
      { id: 'pet_future', ownerId: 'u_ok', name: 'Future' },
      { id: 'pet_restorable', ownerId: 'u_restorable', name: 'Keep' },
      { id: 'pet_anon', ownerId: 'u_anon', name: 'Anon Pet', breed: 'Poodle', careNotes: 'secret' },
      { id: 'pet_hold', ownerId: 'u_anon', name: 'Hold Pet', breed: 'Poodle', careNotes: 'secret' },
      { id: 'pet_unverified', ownerId: 'u_unverified_booked', name: 'Unverified Pet' },
    ],
    sessions: [
      { id: 's_old', userId: 'u_ok', expiresAt: new Date(NOW.getTime() - 8 * 86400000) },
      { id: 's_new', userId: 'u_ok', expiresAt: FUTURE },
    ],
    authTokens: [
      { id: 't_expired', userId: 'u_ok', expiresAt: new Date(NOW.getTime() - 8 * 86400000), usedAt: null },
      { id: 't_used', userId: 'u_ok', expiresAt: FUTURE, usedAt: new Date(NOW.getTime() - 8 * 86400000) },
      { id: 't_new', userId: 'u_ok', expiresAt: FUTURE, usedAt: null },
    ],
    emailOutbox: [
      { id: 'o_sent', userId: 'u_ok', status: 'SENT', sentAt: new Date(NOW.getTime() - 8 * 86400000), updatedAt: OLD, attempts: 1 },
      { id: 'o_fail_retry', userId: 'u_ok', status: 'FAILED', sentAt: null, updatedAt: OLD, attempts: 1 },
      { id: 'o_fail_term', userId: 'u_ok', status: 'FAILED', sentAt: null, updatedAt: OLD, attempts: 3 },
      { id: 'o_pending', userId: 'u_ok', status: 'PENDING', sentAt: null, updatedAt: OLD, attempts: 0 },
    ],
    rateLimits: [
      { id: 'r_old', key: 'r_old', windowStart: new Date(NOW.getTime() - 49 * 3600000) },
      { id: 'r_new', key: 'r_new', windowStart: new Date(NOW.getTime() - 47 * 3600000) },
    ],
    webhookEvents: [
      { id: 'w_old', status: 'PROCESSED', receivedAt: OLD, reference: null },
      { id: 'w_init', status: 'PROCESSED', receivedAt: OLD, reference: 'PAY-INIT' },
      { id: 'w_new', status: 'PROCESSED', receivedAt: RECENT, reference: null },
    ],
    payments: [
      { id: 'p_init', reference: 'PAY-INIT', status: 'INITIATED' },
    ],
    conversations: [
      { id: 'c_old', userId: 'u_ok', expiresAt: new Date(NOW.getTime() - 86400000) },
      { id: 'c_new', userId: 'u_ok', expiresAt: FUTURE },
    ],
    pickupAuthorizations: [
      { id: 'pa_done', bookingId: 'b_done', fullName: 'Uncle Segun', phone: '+2348000000000', verificationNote: 'Saw ID', revocationNote: null },
      { id: 'pa_active', bookingId: 'b_active', fullName: 'Aunt Bisi', phone: '+2348111111111', verificationNote: null, revocationNote: null },
    ],
    handoverEvents: [
      { id: 'h_done', bookingId: 'b_done', note: 'Custody note' },
      { id: 'h_active', bookingId: 'b_active', note: 'Keep active note' },
    ],
    supportRequests: [
      { id: 'sr_resolved', userId: 'u_ok', status: 'RESOLVED', resolvedAt: OLD },
      { id: 'sr_open', userId: 'u_ok', status: 'OPEN', resolvedAt: null },
      { id: 'sr_restorable', userId: 'u_restorable', status: 'RESOLVED', resolvedAt: OLD },
    ],
    emailLogs: [
      { id: 'el_sent', userId: 'u_ok', status: 'SENT', attempts: 1, createdAt: OLD },
      { id: 'el_fail_retry', userId: 'u_ok', status: 'FAILED', attempts: 1, createdAt: OLD },
      { id: 'el_fail_term', userId: 'u_ok', status: 'FAILED', attempts: 4, createdAt: OLD },
      { id: 'el_restorable', userId: 'u_restorable', status: 'SENT', attempts: 1, createdAt: OLD },
      { id: 'el_unverified', userId: 'u_unverified', toEmail: 'stale@example.com', status: 'SENT', attempts: 1, createdAt: OLD },
    ],
  };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${name}`);
    console.error(`  ${error.stack || error.message}`);
  }
}

(async () => {
  const retention = loadTsModule('src/lib/retention.ts', {
    '@/lib/prisma': { __esModule: true, default: {} },
  });

  await test('cutoffs are conservative and service completion requires a closed status plus elapsed end date', () => {
    const cutoffs = retention.getRetentionCutoffs(NOW);
    assert.strictEqual(cutoffs.rateLimits.toISOString(), '2026-12-11T00:00:00.000Z');
    assert.strictEqual(cutoffs.sessions.toISOString(), '2026-12-06T00:00:00.000Z');
    assert.strictEqual(cutoffs.webhookEvents.toISOString(), '2026-09-14T00:00:00.000Z');
    assert.strictEqual(retention.isServiceCompletedBefore({ status: 'CONFIRMED', endDate: OLD }, NOW), false);
    assert.strictEqual(retention.isServiceCompletedBefore({ status: 'COMPLETED', endDate: FUTURE }, NOW), false);
    assert.strictEqual(retention.isServiceCompletedBefore({ status: 'COMPLETED', endDate: OLD }, NOW), true);
    assert.strictEqual(retention.isRestorableAccount({ deletionRequestedAt: OLD, anonymizedAt: null, scheduledPurgeAt: FUTURE }, NOW), true);
    assert.strictEqual(retention.isRestorableAccount({ deletionRequestedAt: OLD, anonymizedAt: OLD, scheduledPurgeAt: FUTURE }, NOW), false);
  });

  await test('cleanup applies 7-day, 48-hour, 90-day, 6-month and restorable-account safeguards', async () => {
    const db = createRetentionDb(buildSeed());
    const result = await retention.runRetentionCleanup({ now: NOW, db });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.tables.find((t) => t.table === 'User-unverified').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'Session-expired').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'AuthToken-expired').count, 2);
    assert.strictEqual(result.tables.find((t) => t.table === 'EmailOutbox-terminal').count, 2);
    assert.strictEqual(result.tables.find((t) => t.table === 'RateLimit-expired').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'WebhookEvent-terminal').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'Conversation-expired').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'Booking-snapshot-completed').count, 3);
    assert.strictEqual(result.tables.find((t) => t.table === 'PickupAuthorization-completed').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'HandoverEvent-note-completed').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'SupportRequest-resolved').count, 1);
    assert.strictEqual(result.tables.find((t) => t.table === 'EmailLog-terminal').count, 2);
    assert.strictEqual(result.tables.find((t) => t.table === 'Pet-deferred-anonymisation').count, 1);

    assert.strictEqual(byId(db.sessions, 's_old'), null);
    assert.ok(byId(db.sessions, 's_new'));
    assert.strictEqual(byId(db.authTokens, 't_new') != null, true);
    assert.strictEqual(byId(db.emailOutboxes, 'o_fail_retry') != null, true);
    assert.strictEqual(byId(db.emailOutboxes, 'o_pending') != null, true);
    assert.strictEqual(byId(db.rateLimits, 'r_new') != null, true);
    assert.strictEqual(byId(db.webhookEvents, 'w_init') != null, true);
    assert.strictEqual(byId(db.webhookEvents, 'w_new') != null, true);
    assert.strictEqual(byId(db.bookings, 'b_restorable').petNameSnapshot, 'Keep Secret');
    assert.strictEqual(byId(db.bookings, 'b_active').petNameSnapshot, 'Active Secret');
    assert.strictEqual(byId(db.bookings, 'b_future').petNameSnapshot, 'Future Secret');
    assert.strictEqual(byId(db.bookings, 'b_done').petNameSnapshot, 'Anonymised Pet');
    assert.strictEqual(byId(db.pickupAuthorizations, 'pa_active').fullName, 'Aunt Bisi');
    assert.strictEqual(byId(db.pickupAuthorizations, 'pa_done').fullName, 'Anonymised Person');
    assert.strictEqual(byId(db.handoverEvents, 'h_active').note, 'Keep active note');
    assert.strictEqual(byId(db.handoverEvents, 'h_done').note, null);
    assert.strictEqual(byId(db.supportRequests, 'sr_open') != null, true);
    assert.strictEqual(byId(db.supportRequests, 'sr_restorable') != null, true);
    assert.strictEqual(byId(db.emailLogs, 'el_fail_retry') != null, true);
    assert.strictEqual(byId(db.emailLogs, 'el_restorable') != null, true);
    assert.strictEqual(byId(db.emailLogs, 'el_unverified'), null);
    assert.strictEqual(byId(db.users, 'u_unverified'), null);
    assert.ok(byId(db.users, 'u_unverified_booked'));
    assert.strictEqual(byId(db.pets, 'pet_anon').name, 'Anonymised Pet');
    assert.strictEqual(byId(db.pets, 'pet_hold').name, 'Hold Pet');
  });

  await test('bounded batches stop at the configured maximum', async () => {
    const sessions = Array.from({ length: 250 }, (_, index) => ({
      id: `s_${String(index).padStart(3, '0')}`,
      userId: 'u_many',
      expiresAt: new Date(NOW.getTime() - 8 * 86400000),
    }));
    const db = createRetentionDb({ sessions });
    const result = await retention.runRetentionCleanup({ now: NOW, db, maxBatches: 2 });
    const sessionTable = result.tables.find((t) => t.table === 'Session-expired');
    assert.strictEqual(sessionTable.count, 200);
    assert.strictEqual(sessionTable.batches, 2);
    assert.strictEqual(db.sessions.length, 50);
  });

  console.log(`\n=== Retention Cleanup Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
})().catch((error) => {
  console.error('Retention cleanup test suite crashed:', error);
  process.exit(1);
});
