const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets Task 5 Step 7 - Account Purge Redaction Tests ===\n');

const ROOT = path.resolve(__dirname, '..');
const NOW = new Date('2026-12-13T00:00:00.000Z');
const OLD = new Date('2026-01-01T00:00:00.000Z');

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
        if (fs.existsSync(candidate)) return loadTsModule(path.relative(ROOT, candidate), customMocks);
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

function matchWhere(record, where = {}, db) {
  if (!where || typeof where !== 'object') return true;
  if (where.AND && !where.AND.every((clause) => matchWhere(record, clause, db))) return false;
  if (where.OR && !where.OR.some((clause) => matchWhere(record, clause, db))) return false;
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'AND' || key === 'OR') continue;
    if (key === 'booking') {
      const booking = byId(db.bookings, record.bookingId);
      const target = condition.is === undefined ? condition : condition.is;
      if (!booking || !matchWhere(booking, target, db)) return false;
      continue;
    }
    if (key === 'customer') {
      const user = byId(db.users, record.customerId);
      const target = condition.is === undefined ? condition : condition.is;
      if (!user || !matchWhere(user, target, db)) return false;
      continue;
    }
    if (key === 'owner') {
      const user = byId(db.users, record.ownerId);
      const target = condition.is === undefined ? condition : condition.is;
      if (!user || !matchWhere(user, target, db)) return false;
      continue;
    }
    if (key === 'bookings' && condition?.none !== undefined) {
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
    findMany: async ({ where }) => rows.filter((row) => matchWhere(row, where, db)).map((row) => ({ ...row })),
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
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && value.increment) {
            row[key] = (row[key] || 0) + value.increment;
          } else if (key === 'verifySummary' && value && Object.keys(value).length === 0) {
            row[key] = null;
          } else {
            row[key] = value;
          }
        }
        count++;
      }
      return { count };
    },
  };
}

function createDb() {
  const db = {
    users: [{
      id: 'u1',
      email: 'owner@example.com',
      name: 'Owner Name',
      phone: '+2348000000000',
      customerId: '1234',
      passwordHash: 'hash',
      role: 'CUSTOMER',
      isActive: false,
      deletionRequestedAt: OLD,
      scheduledPurgeAt: OLD,
      anonymizedAt: null,
      sessionVersion: 1,
    }],
    sessions: [{ id: 's1', userId: 'u1' }],
    authTokens: [{ id: 't1', userId: 'u1' }],
    emailOutboxes: [{ id: 'o1', userId: 'u1' }],    conversations: [{ id: 'c1', userId: 'u1' }],
    messages: [{ id: 'm1', conversationId: 'c1' }],
    pets: [
      { id: 'p_done', ownerId: 'u1', name: 'Bella', breed: 'Poodle', careNotes: 'secret', archivedAt: null },
      { id: 'p_active', ownerId: 'u1', name: 'Active Pet', breed: 'Poodle', careNotes: 'active secret', archivedAt: null },
      { id: 'p_unbooked', ownerId: 'u1', name: 'Unbooked', breed: null, careNotes: null, archivedAt: null },
    ],
    bookings: [
      { id: 'b_done', customerId: 'u1', petId: 'p_done', status: 'COMPLETED', endDate: OLD, petNameSnapshot: 'Bella' },
      { id: 'b_active', customerId: 'u1', petId: 'p_active', status: 'CONFIRMED', endDate: OLD, petNameSnapshot: 'Active Pet' },
    ],
    pickupAuthorizations: [
      { id: 'pa_done', bookingId: 'b_done', fullName: 'Uncle Segun', phone: '+2348055556666', verificationNote: 'Saw ID', revocationNote: 'None' },
      { id: 'pa_active', bookingId: 'b_active', fullName: 'Aunt Bisi', phone: '+2348077778888', verificationNote: 'Active note', revocationNote: null },
    ],
    handoverEvents: [
      { id: 'h_done', bookingId: 'b_done', note: 'Pickup note' },
      { id: 'h_active', bookingId: 'b_active', note: 'Active custody note' },
    ],
    supportRequests: [
      { id: 'sr_resolved', userId: 'u1', email: 'owner@example.com', name: 'Owner Name', message: 'Resolved message', status: 'RESOLVED', resolvedAt: OLD },
      { id: 'sr_open', userId: 'u1', email: 'owner@example.com', name: 'Owner Name', message: 'Open message', status: 'OPEN', resolvedAt: null },
    ],
    emailLogs: [
      { id: 'el_sent', userId: 'u1', toEmail: 'owner@example.com', template: 'BOOKING_CONFIRMED', status: 'SENT', attempts: 1, lastError: 'smtp failed', providerMessageId: 'pm1' },
      { id: 'el_deletion_pending', userId: 'u1', toEmail: 'owner@example.com', template: 'ACCOUNT_DELETION_CONFIRMATION', status: 'PENDING', attempts: 1, lastError: null, providerMessageId: null },
    ],
    payments: [
      { id: 'pay_done', bookingId: 'b_done', reference: 'PAY-1', status: 'SUCCEEDED', amountKobo: 500000, accessCode: 'ac_secret', gatewayResponse: 'Approved', verifySummary: { id: 1, customer: { email: 'owner@example.com' } } },
      { id: 'pay_active', bookingId: 'b_active', reference: 'PAY-2', status: 'SUCCEEDED', amountKobo: 700000, accessCode: 'ac_active', gatewayResponse: 'Approved', verifySummary: { id: 2, customer: { email: 'owner@example.com' } } },
    ],
    auditEvents: [],
  };

  for (const key of ['users', 'sessions', 'authTokens', 'conversations', 'messages', 'pets', 'bookings', 'pickupAuthorizations', 'handoverEvents', 'supportRequests', 'emailLogs', 'payments']) {
    db[key.replace(/s$/, '')] = makeModel(db[key], db);
  }
  db.emailOutbox = makeModel(db.emailOutboxes, db);
  db.auditEvent = {
    create: async ({ data }) => {
      const event = { id: `aud_${db.auditEvents.length + 1}`, ...data };
      db.auditEvents.push(event);
      return event;
    },
  };
  db.$queryRaw = async () => [];
  db.$transaction = async (fn) => fn(db);
  return db;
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
  const db = createDb();
  const accountDeletion = loadTsModule('src/lib/account-deletion.ts', {
    '@/lib/prisma': { __esModule: true, default: db },
    '@/lib/auth': {
      isUserAccountLocked: () => true,
      revokeAllUserSessions: async () => {},
    },
    '@/lib/validations/account-deletion': {
      customerAccountDeletionSchema: { safeParse: () => ({ success: false }) },
      customerAccountRestoreSchema: { safeParse: () => ({ success: false }) },
      managerCustomerDeletionSchema: { safeParse: () => ({ success: false }) },
      sanitizeAuditReason: (value) => value,
    },
    '@/inngest/client': { inngest: { send: async () => {} } },
    '@/inngest/functions/send-account-deletion-email': {
      ACCOUNT_DELETION_CONFIRMATION_EVENT: 'account/deletion.confirmation',
      processAccountDeletionEmailLog: async () => ({ success: true }),
    },
    '@/lib/retention': {
      CLOSED_BOOKING_STATUSES: ['COMPLETED', 'NO_SHOW', 'EXPIRED'],
      isActiveBooking: (booking, now) =>
        ['PENDING_PAYMENT', 'CONFIRMED', 'NEEDS_ATTENTION'].includes(booking.status) ||
        (booking.endDate ? new Date(booking.endDate).getTime() >= now.getTime() : false),
    },
  });

  await test('completed services are redacted immediately while active services and restoration-safe records are preserved', async () => {
    const outcome = await accountDeletion.purgeDeletedAccount('u1', { now: NOW, db });
    assert.strictEqual(outcome.outcome, 'PURGED');

    assert.strictEqual(byId(db.users, 'u1').email, 'deleted-u1@anonymized.invalid');
    assert.strictEqual(byId(db.users, 'u1').name, null);
    assert.strictEqual(byId(db.users, 'u1').phone, null);

    assert.strictEqual(byId(db.pets, 'p_unbooked'), null);
    assert.strictEqual(byId(db.pets, 'p_done').name, 'Anonymised Pet');
    assert.strictEqual(byId(db.pets, 'p_done').breed, null);
    assert.strictEqual(byId(db.pets, 'p_done').careNotes, null);
    assert.strictEqual(byId(db.pets, 'p_active').name, 'Active Pet');
    assert.strictEqual(byId(db.pets, 'p_active').careNotes, 'active secret');

    assert.strictEqual(byId(db.bookings, 'b_done').petNameSnapshot, 'Anonymised Pet');
    assert.strictEqual(byId(db.bookings, 'b_active').petNameSnapshot, 'Active Pet');
    assert.strictEqual(byId(db.bookings, 'b_done').status, 'COMPLETED');
    assert.strictEqual(byId(db.bookings, 'b_done').endDate.toISOString(), OLD.toISOString());

    assert.strictEqual(byId(db.pickupAuthorizations, 'pa_done').fullName, 'Anonymised Person');
    assert.strictEqual(byId(db.pickupAuthorizations, 'pa_done').phone, '[redacted]');
    assert.strictEqual(byId(db.pickupAuthorizations, 'pa_done').verificationNote, null);
    assert.strictEqual(byId(db.pickupAuthorizations, 'pa_active').fullName, 'Aunt Bisi');

    assert.strictEqual(byId(db.handoverEvents, 'h_done').note, null);
    assert.strictEqual(byId(db.handoverEvents, 'h_active').note, 'Active custody note');

    const resolvedSupport = byId(db.supportRequests, 'sr_resolved');
    assert.strictEqual(resolvedSupport.email, 'deleted-u1@anonymized.invalid');
    assert.strictEqual(resolvedSupport.name, 'Anonymised Person');
    assert.strictEqual(resolvedSupport.message, '[redacted on account deletion]');
    const openSupport = byId(db.supportRequests, 'sr_open');
    assert.strictEqual(openSupport.email, 'owner@example.com');
    assert.strictEqual(openSupport.name, 'Owner Name');
    assert.strictEqual(openSupport.message, '[redacted on account deletion]');

    assert.strictEqual(byId(db.emailLogs, 'el_sent').toEmail, 'deleted-u1@anonymized.invalid');
    assert.strictEqual(byId(db.emailLogs, 'el_sent').lastError, null);
    assert.strictEqual(byId(db.emailLogs, 'el_sent').providerMessageId, null);
    assert.strictEqual(byId(db.emailLogs, 'el_deletion_pending').toEmail, 'owner@example.com');

    for (const payment of db.payments) {
      assert.strictEqual(payment.status, 'SUCCEEDED');
      assert.strictEqual(typeof payment.amountKobo, 'number');
      assert.strictEqual(payment.accessCode, null);
      assert.strictEqual(payment.verifySummary, null);
      assert.strictEqual(payment.gatewayResponse, null);
    }

    assert.strictEqual(db.sessions.length, 0);
    assert.strictEqual(db.authTokens.length, 0);
    assert.strictEqual(db.emailOutboxes.length, 0);
    assert.strictEqual(db.conversations.length, 0);
    assert.strictEqual(db.messages.length, 0);
    assert.strictEqual(db.auditEvents.length, 1);

    const auditText = JSON.stringify(db.auditEvents[0]);
    assert.strictEqual(auditText.includes('owner@example.com'), false);
    assert.strictEqual(auditText.includes('+2348000000000'), false);
    assert.strictEqual(auditText.includes('Bella'), false);
    assert.strictEqual(auditText.includes('Uncle Segun'), false);
  });

  await test('purge returns privacy-safe counts and never deletes financial or audit history', async () => {
    const outcome = await accountDeletion.purgeDeletedAccount('u1', { now: NOW, db });
    assert.strictEqual(outcome.outcome, 'SKIPPED');
    assert.strictEqual(outcome.reason, 'ALREADY_ANONYMIZED');
    assert.strictEqual(db.payments.length, 2);
    assert.strictEqual(db.bookings.length, 2);
    assert.strictEqual(db.auditEvents.length, 1);
  });

  console.log(`\n=== Account Purge Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
})().catch((error) => {
  console.error('Account purge test suite crashed:', error);
  process.exit(1);
});
