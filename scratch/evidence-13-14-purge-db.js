#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { PrismaClient } = require('@prisma/client');

const ROOT = path.resolve(__dirname, '..');
const APPROVED_DATABASE_NAME = 'goodpets_task5_purge_test';
const FIXTURE_ID_PREFIX = 't5purge_';
const FIXTURE_EMAIL_PREFIX = 'task5-purge-evidence-';
const FIXTURE_AUDIT_MARKER = 'TASK5_PURGE_FIXTURE';
const ALLOWED_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

const FIXTURES = {
  expired: {
    id: 't5purge_expired',
    email: 'task5-purge-evidence-expired@example.test',
    customerId: '9101',
  },
  grace: {
    id: 't5purge_grace',
    email: 'task5-purge-evidence-grace@example.test',
    customerId: '9102',
  },
  restored: {
    id: 't5purge_restored',
    email: 'task5-purge-evidence-restored@example.test',
    customerId: '9103',
  },
  active: {
    id: 't5purge_active',
    email: 'task5-purge-evidence-active@example.test',
    customerId: '9104',
  },
  anonymised: {
    id: 't5purge_anonymised',
    email: 'deleted-t5purge_anonymised@anonymized.invalid',
    customerId: null,
  },
};

const FIXTURE_USER_IDS = Object.values(FIXTURES).map((fixture) => fixture.id);
const PET_UNBOOKED_ID = 't5purge_pet_unbooked';
const PET_BOOKED_ID = 't5purge_pet_booked';
const BOOKING_ID = 't5purge_booking';
const PAYMENT_ID = 't5purge_payment';
const SESSION_ID = 't5purge_session';
const AUTH_TOKEN_ID = 't5purge_auth_token';
const OUTBOX_ID = 't5purge_outbox';
const CONVERSATION_ID = 't5purge_conversation';
const AUDIT_BASELINE_ID = 't5purge_audit_baseline';

const USAGE = [
  'Usage:',
  '  node scratch/evidence-13-14-purge-db.js seed --expected-db=goodpets_task5_purge_test --expected-host=localhost --i-approve-isolated-db=yes',
  '  node scratch/evidence-13-14-purge-db.js verify --expected-db=goodpets_task5_purge_test --expected-host=localhost --i-approve-isolated-db=yes',
  '  node scratch/evidence-13-14-purge-db.js run-one --expected-db=goodpets_task5_purge_test --expected-host=localhost --i-approve-isolated-db=yes',
  '  node scratch/evidence-13-14-purge-db.js run-two --expected-db=goodpets_task5_purge_test --expected-host=localhost --i-approve-isolated-db=yes',
  '  node scratch/evidence-13-14-purge-db.js cleanup --expected-db=goodpets_task5_purge_test --expected-host=localhost --i-approve-isolated-db=yes',
  '',
  'The script only accepts a local database named goodpets_task5_purge_test.',
  'Set DATABASE_URL and DIRECT_URL to that isolated database before running.',
].join('\n');

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const command = argv[0];
  const options = {};
  for (const raw of argv.slice(1)) {
    const match = /^--([a-z0-9-]+)=(.*)$/i.exec(raw);
    if (!match) {
      fail(`Unknown argument: ${raw}`);
    }
    options[match[1]] = match[2];
  }
  return { command, options };
}

function parseDatabaseUrl(rawValue, label) {
  if (!rawValue || !rawValue.trim()) {
    fail(`${label} is not set. Refusing to connect.`);
  }
  let parsed;
  try {
    parsed = new URL(rawValue);
  } catch {
    fail(`${label} is not a valid PostgreSQL URL.`);
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    fail(`${label} must use a postgresql:// URL.`);
  }
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!databaseName || databaseName.includes('/')) {
    fail(`${label} does not contain a valid database name.`);
  }
  return {
    host: parsed.hostname,
    port: parsed.port || '5432',
    databaseName,
    schema: parsed.searchParams.get('schema') || 'public',
  };
}

function assertSafeTarget(options) {
  if (process.env.NODE_ENV === 'production') {
    fail('NODE_ENV=production is never allowed for purge evidence.');
  }
  if (options['i-approve-isolated-db'] !== 'yes') {
    fail('Missing --i-approve-isolated-db=yes confirmation.');
  }
  if (options['expected-db'] !== APPROVED_DATABASE_NAME) {
    fail(`--expected-db must be ${APPROVED_DATABASE_NAME}.`);
  }
  if (!options['expected-host']) {
    fail('Missing --expected-host=<host> confirmation.');
  }

  const primary = parseDatabaseUrl(process.env.DATABASE_URL, 'DATABASE_URL');
  if (primary.databaseName !== APPROVED_DATABASE_NAME) {
    fail(`DATABASE_URL targets "${primary.databaseName}", not ${APPROVED_DATABASE_NAME}.`);
  }
  if (primary.databaseName === 'task4_migrations_lab') {
    fail('Refusing to use task4_migrations_lab.');
  }
  if (primary.host !== options['expected-host']) {
    fail(`DATABASE_URL host "${primary.host}" does not match --expected-host.`);
  }
  if (!ALLOWED_LOCAL_HOSTS.has(primary.host)) {
    fail(`Refusing non-local host "${primary.host}" for purge evidence.`);
  }
  if (primary.schema !== 'public') {
    fail('Refusing a non-public schema for purge evidence.');
  }

  if (process.env.DIRECT_URL) {
    const direct = parseDatabaseUrl(process.env.DIRECT_URL, 'DIRECT_URL');
    if (
      direct.databaseName !== APPROVED_DATABASE_NAME ||
      direct.host !== primary.host ||
      direct.schema !== 'public'
    ) {
      fail('DIRECT_URL must target the same approved local test database.');
    }
  }

  return {
    host: primary.host,
    port: primary.port,
    databaseName: primary.databaseName,
    schema: primary.schema,
    display: `${primary.host}:${primary.port}/${primary.databaseName}?schema=${primary.schema}`,
  };
}

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function baseUser(fixture, overrides = {}) {
  return {
    id: fixture.id,
    email: fixture.email,
    customerId: fixture.customerId,
    name: `Task 5 Purge ${fixture.id}`,
    phone: '+2348000000000',
    passwordHash: 'task5-purge-evidence-not-a-real-hash',
    emailVerified: new Date(),
    role: 'CUSTOMER',
    isActive: true,
    deletionRequestedAt: null,
    scheduledPurgeAt: null,
    anonymizedAt: null,
    sessionVersion: 1,
    ...overrides,
  };
}

async function assertFixturesAbsent(prisma) {
  const [foreignUsers, fixtureUsers] = await Promise.all([
    prisma.user.count({
      where: { NOT: { id: { startsWith: FIXTURE_ID_PREFIX } } },
    }),
    prisma.user.count({ where: { id: { startsWith: FIXTURE_ID_PREFIX } } }),
  ]);
  if (foreignUsers > 0) {
    fail(
      `Refusing to seed: database contains ${foreignUsers} non-fixture user(s). ` +
        'Use only a fresh isolated database for purge evidence.'
    );
  }
  if (fixtureUsers > 0) {
    fail('Task 5 purge fixtures already exist. Run cleanup before seeding; do not reseed between runs.');
  }
}

async function seedFixtures(prisma) {
  await assertFixturesAbsent(prisma);
  const now = new Date();
  const day = 24 * 60 * 60 * 1000;
  const at = (offsetDays) => new Date(now.getTime() + offsetDays * day);
  const serviceDate = at(3);

  await prisma.$transaction(async (tx) => {
    await tx.user.create({
      data: baseUser(FIXTURES.expired, {
        name: 'Task 5 Purge Expired',
        phone: '+2348000000001',
        isActive: false,
        deletionRequestedAt: at(-31),
        scheduledPurgeAt: at(-1),
        sessionVersion: 2,
      }),
    });
    await tx.user.create({
      data: baseUser(FIXTURES.grace, {
        name: 'Task 5 Purge In Grace',
        phone: '+2348000000002',
        isActive: false,
        deletionRequestedAt: at(-20),
        scheduledPurgeAt: at(10),
        sessionVersion: 2,
      }),
    });
    await tx.user.create({ data: baseUser(FIXTURES.restored) });
    await tx.user.create({ data: baseUser(FIXTURES.active) });
    await tx.user.create({
      data: {
        ...baseUser(FIXTURES.anonymised, {
          name: null,
          phone: null,
          passwordHash: null,
          emailVerified: null,
          isActive: false,
          deletionRequestedAt: at(-45),
          scheduledPurgeAt: at(-15),
          anonymizedAt: at(-5),
          sessionVersion: 3,
        }),
      },
    });

    await tx.pet.create({
      data: {
        id: PET_UNBOOKED_ID,
        ownerId: FIXTURES.expired.id,
        name: 'Unbooked Purge Pet',
        species: 'CAT',
        breed: 'Tabby',
        careNotes: 'Synthetic evidence fixture',
      },
    });
    await tx.pet.create({
      data: {
        id: PET_BOOKED_ID,
        ownerId: FIXTURES.expired.id,
        name: 'Booked Purge Pet',
        species: 'DOG',
        breed: 'Poodle',
        careNotes: 'Synthetic evidence fixture',
      },
    });

    await tx.booking.create({
      data: {
        id: BOOKING_ID,
        reference: 'T5PURGE-BOOKING-1',
        idempotencyKey: 't5purge-idempotency-1',
        customerId: FIXTURES.expired.id,
        petId: PET_BOOKED_ID,
        serviceType: 'GROOMING',
        groomingPackage: 'BASIC',
        status: 'CONFIRMED',
        startDate: serviceDate,
        endDate: serviceDate,
        quantity: 1,
        petNameSnapshot: 'Booked Purge Pet',
        petSpeciesSnapshot: 'DOG',
        sizeTierSnapshot: 'SMALL',
        unitPriceKobo: 2500000,
        totalKobo: 2500000,
        currency: 'NGN',
        confirmedAt: at(-2),
      },
    });

    await tx.payment.create({
      data: {
        id: PAYMENT_ID,
        bookingId: BOOKING_ID,
        reference: 'T5PURGE-PAYMENT-1',
        amountKobo: 2500000,
        currency: 'NGN',
        status: 'SUCCEEDED',
        channel: 'card',
        paidAt: at(-2),
        verifiedAt: at(-2),
      },
    });

    await tx.session.create({
      data: {
        id: SESSION_ID,
        userId: FIXTURES.expired.id,
        tokenHash: 't5purge-session-token-hash',
        sessionVersion: 2,
        expiresAt: at(30),
        lastActiveAt: now,
      },
    });

    await tx.authToken.create({
      data: {
        id: AUTH_TOKEN_ID,
        userId: FIXTURES.expired.id,
        purpose: 'PASSWORD_RESET',
        tokenHash: 't5purge-auth-token-hash',
        expiresAt: at(1),
      },
    });

    await tx.emailOutbox.create({
      data: {
        id: OUTBOX_ID,
        userId: FIXTURES.expired.id,
        toEmail: FIXTURES.expired.email,
        status: 'SENT',
        sentAt: at(-31),
      },
    });

    await tx.conversation.create({
      data: {
        id: CONVERSATION_ID,
        userId: FIXTURES.expired.id,
        title: 'Synthetic purge conversation',
        expiresAt: at(365),
        messages: {
          create: [
            {
              role: 'USER',
              content: 'Synthetic evidence message one',
              outcome: 'ANSWERED',
            },
            {
              role: 'ASSISTANT',
              content: 'Synthetic evidence message two',
              outcome: 'ANSWERED',
            },
          ],
        },
      },
    });

    await tx.auditEvent.create({
      data: {
        id: AUDIT_BASELINE_ID,
        actorId: null,
        actorRole: null,
        action: 'TASK5_PURGE_FIXTURE_BASELINE',
        entityType: 'User',
        entityId: FIXTURES.expired.id,
        before: { fixture: true },
        after: { fixture: true },
        note: `${FIXTURE_AUDIT_MARKER}: synthetic baseline audit`,
      },
    });
  });
}

function comparableSnapshot(snapshot) {
  return {
    users: snapshot.users,
    expiredAccount: snapshot.expiredAccount,
    expiredPets: snapshot.expiredPets,
    expiredBookings: snapshot.expiredBookings,
    expiredPayments: snapshot.expiredPayments,
    auditEvents: snapshot.auditEvents,
  };
}

async function captureSnapshot(prisma, target, label) {
  const users = await prisma.user.findMany({
    where: { id: { in: FIXTURE_USER_IDS } },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      email: true,
      customerId: true,
      name: true,
      phone: true,
      passwordHash: true,
      isActive: true,
      deletionRequestedAt: true,
      scheduledPurgeAt: true,
      anonymizedAt: true,
      sessionVersion: true,
    },
  });

  const mappedUsers = users.map((user) => ({
    id: user.id,
    email: user.email,
    customerId: user.customerId,
    name: user.name,
    phone: user.phone,
    passwordHashSet: user.passwordHash != null,
    isActive: user.isActive,
    deletionRequestedAt: iso(user.deletionRequestedAt),
    scheduledPurgeAt: iso(user.scheduledPurgeAt),
    anonymizedAt: iso(user.anonymizedAt),
    sessionVersion: user.sessionVersion,
  }));

  const expiredId = FIXTURES.expired.id;
  const expiredPets = await prisma.pet.findMany({
    where: { ownerId: expiredId },
    orderBy: { id: 'asc' },
    select: { id: true, name: true, breed: true, careNotes: true, archivedAt: true },
  });
  const expiredBookings = await prisma.booking.findMany({
    where: { customerId: expiredId },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      reference: true,
      status: true,
      petNameSnapshot: true,
      totalKobo: true,
    },
  });
  const bookingIds = expiredBookings.map((booking) => booking.id);
  const expiredPayments = await prisma.payment.findMany({
    where: { bookingId: { in: bookingIds } },
    orderBy: { id: 'asc' },
    select: { id: true, reference: true, status: true, amountKobo: true },
  });
  const conversationIds = (
    await prisma.conversation.findMany({
      where: { userId: expiredId },
      select: { id: true },
    })
  ).map((conversation) => conversation.id);

  const expiredAccount = {
    email: mappedUsers.find((user) => user.id === expiredId)?.email ?? null,
    anonymizedAt: mappedUsers.find((user) => user.id === expiredId)?.anonymizedAt ?? null,
    counts: {
      sessions: await prisma.session.count({ where: { userId: expiredId } }),
      authTokens: await prisma.authToken.count({ where: { userId: expiredId } }),
      emailOutbox: await prisma.emailOutbox.count({ where: { userId: expiredId } }),
      conversations: conversationIds.length,
      messages:
        conversationIds.length > 0
          ? await prisma.message.count({ where: { conversationId: { in: conversationIds } } })
          : 0,
      pets: expiredPets.length,
      bookings: expiredBookings.length,
      payments: expiredPayments.length,
      auditEvents: await prisma.auditEvent.count({
        where: { OR: [{ entityId: expiredId }, { note: { contains: FIXTURE_AUDIT_MARKER } }] },
      }),
    },
  };

  const auditEvents = await prisma.auditEvent.findMany({
    where: { OR: [{ entityId: { in: FIXTURE_USER_IDS } }, { note: { contains: FIXTURE_AUDIT_MARKER } }] },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, action: true, entityId: true, note: true, createdAt: true },
  });

  return {
    label,
    capturedAt: new Date().toISOString(),
    database: target,
    users: mappedUsers,
    expiredAccount,
    expiredPets: expiredPets.map((pet) => ({
      id: pet.id,
      name: pet.name,
      breed: pet.breed,
      careNotes: pet.careNotes,
      archivedAt: iso(pet.archivedAt),
    })),
    expiredBookings: expiredBookings.map((booking) => ({
      id: booking.id,
      reference: booking.reference,
      status: booking.status,
      petNameSnapshot: booking.petNameSnapshot,
      totalKobo: booking.totalKobo,
    })),
    expiredPayments: expiredPayments.map((payment) => ({
      id: payment.id,
      reference: payment.reference,
      status: payment.status,
      amountKobo: payment.amountKobo,
    })),
    auditEvents: auditEvents.map((event) => ({
      id: event.id,
      action: event.action,
      entityId: event.entityId,
      note: event.note,
      createdAt: iso(event.createdAt),
    })),
  };
}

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
      for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
        const candidate = path.resolve(ROOT, mappedRel + suffix);
        if (fs.existsSync(candidate)) {
          return loadTsModule(path.relative(ROOT, candidate), customMocks);
        }
      }
      fail(`Cannot resolve alias import: ${request}`);
    }
    return originalRequire(request);
  };
  mod._compile(transpiled.outputText, fullPath);
  return mod.exports;
}

function loadScheduledPurge(prisma) {
  const inngestStub = {
    inngest: {
      send: async () => {},
      createFunction: (cfg, handler) => ({ cfg, handler }),
    },
  };
  const authStub = {
    isUserAccountLocked: () => false,
    revokeAllUserSessions: async () => ({}),
  };
  const emailWorkerStub = {
    ACCOUNT_DELETION_CONFIRMATION_EVENT: 'account/deletion.confirmation',
    processAccountDeletionEmailLog: async () => ({}),
  };
  const validationModule = loadTsModule('src/lib/validations/account-deletion.ts');
  const accountDeletionModule = loadTsModule('src/lib/account-deletion.ts', {
    '@/lib/prisma': prisma,
    '@/lib/auth': authStub,
    '@/lib/validations/account-deletion': validationModule,
    '@/inngest/client': inngestStub,
    '@/inngest/functions/send-account-deletion-email': emailWorkerStub,
  });
  return loadTsModule('src/inngest/functions/purge-deleted-accounts.ts', {
    '@/inngest/client': inngestStub,
    '@/lib/prisma': prisma,
    '@/lib/account-deletion': accountDeletionModule,
  });
}

async function invokeScheduledPurge(prisma) {
  const purgeModule = loadScheduledPurge(prisma);
  const fn = purgeModule.purgeDeletedAccountsFunction;
  const logs = [];
  const originalInfo = console.info;
  const originalError = console.error;
  console.info = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  let summary;
  let error;
  try {
    summary = await fn.handler({
      step: {
        run: async (_id, callback) => callback(),
      },
    });
  } catch (caught) {
    error = caught;
  } finally {
    console.info = originalInfo;
    console.error = originalError;
  }
  return {
    summary,
    error,
    logs,
    config: {
      id: fn.cfg.id,
      triggers: fn.cfg.triggers,
      retries: fn.cfg.retries,
    },
  };
}

function printRunHeader(command, target, config) {
  console.log(`=== GoodPets Task 5 Evidence — Scheduled purge ${command === 'run-one' ? 'run one' : 'run two'} ===`);
  console.log(`executedAt: ${new Date().toISOString()}`);
  console.log(`database: ${target.display}`);
  console.log(`functionId: ${config.id}`);
  console.log(`cron: ${JSON.stringify(config.triggers)}`);
  console.log(`retries: ${config.retries}`);
  console.log(
    'execution: local invocation of the actual scheduled Inngest function handler; step.run executes the batch once (no Inngest server)'
  );
}

async function runEvidence(prisma, target, command) {
  const fixtureCount = await prisma.user.count({
    where: { id: { startsWith: FIXTURE_ID_PREFIX } },
  });
  if (fixtureCount === 0) {
    fail('No purge fixtures found. Run seed first.');
  }

  const before = await captureSnapshot(prisma, target, `${command}:before`);
  const expiredBefore = before.users.find((user) => user.id === FIXTURES.expired.id);
  if (!expiredBefore) {
    fail('Expired fixture is missing from the database.');
  }
  if (command === 'run-one' && expiredBefore.anonymizedAt != null) {
    fail('run-one requires an un-purged expired fixture. Clean up and seed a fresh database.');
  }
  if (command === 'run-two' && expiredBefore.anonymizedAt == null) {
    fail('run-two requires run-one to have completed first.');
  }

  const result = await invokeScheduledPurge(prisma);
  printRunHeader(command, target, result.config);
  console.log('--- BEFORE ---');
  console.log(JSON.stringify(before, null, 2));
  console.log('--- PURGE LOGS ---');
  for (const line of result.logs) {
    console.log(line);
  }
  console.log('--- HANDLER SUMMARY ---');
  console.log(JSON.stringify(result.summary, null, 2));

  if (result.error) {
    console.error(`--- HANDLER ERROR ---`);
    console.error(result.error.message);
    throw result.error;
  }

  const after = await captureSnapshot(prisma, target, `${command}:after`);
  console.log('--- AFTER ---');
  console.log(JSON.stringify(after, null, 2));

  const expiredAfter = after.users.find((user) => user.id === FIXTURES.expired.id);
  assert.ok(expiredAfter, 'Expired user must still exist after purge (anonymised, not deleted)');
  const startLogs = result.logs.filter((line) => line.includes('Starting scheduled purge run'));
  const finishLogs = result.logs.filter((line) => line.includes('Completed scheduled purge run'));
  assert.equal(startLogs.length, 1, 'Exactly one start log is required');
  assert.equal(finishLogs.length, 1, 'Exactly one finish log is required');
  assert.match(finishLogs[0], /startedAt=/, 'Finish log must include startedAt');
  assert.match(finishLogs[0], /finishedAt=/, 'Finish log must include finishedAt');
  assert.match(finishLogs[0], /durationMs=\d+/, 'Finish log must include durationMs');

  if (command === 'run-one') {
    assert.equal(result.summary.candidatesCount, 1, 'Run one must select the expired fixture');
    assert.equal(result.summary.purgedCount, 1, 'Run one must purge the expired fixture');
    assert.equal(result.summary.failedCount, 0, 'Run one must not fail');
    assert.notEqual(expiredAfter.anonymizedAt, null, 'Expired fixture must be anonymised');
    assert.match(expiredAfter.email, /^deleted-t5purge_expired@anonymized\.invalid$/, 'Email must be anonymised');
    assert.equal(expiredAfter.customerId, null, 'customerId must be null');
    assert.equal(expiredAfter.name, null, 'name must be null');
    assert.equal(expiredAfter.phone, null, 'phone must be null');
    assert.equal(expiredAfter.passwordHashSet, false, 'passwordHash must be null');
    assert.equal(after.expiredAccount.counts.sessions, 0, 'Sessions must be deleted');
    assert.equal(after.expiredAccount.counts.authTokens, 0, 'Auth tokens must be deleted');
    assert.equal(after.expiredAccount.counts.emailOutbox, 0, 'Email outbox must be deleted');
    assert.equal(after.expiredAccount.counts.conversations, 0, 'Conversations must be deleted');
    assert.equal(after.expiredAccount.counts.messages, 0, 'Messages must be deleted');
    assert.equal(after.expiredPets.length, 1, 'Only the booked pet must remain');
    assert.equal(after.expiredPets[0].name, 'Anonymised Pet', 'Booked pet must be anonymised');
    assert.equal(after.expiredBookings[0].petNameSnapshot, 'Anonymised Pet', 'Booking snapshot must be anonymised');
    assert.equal(after.expiredPayments[0].status, 'SUCCEEDED', 'Payment history must be retained');
    assert.ok(
      after.auditEvents.some((event) => event.action === 'ACCOUNT_PURGED'),
      'ACCOUNT_PURGED audit event is required'
    );

    const otherUsersBefore = before.users.filter((user) => user.id !== FIXTURES.expired.id);
    const otherUsersAfter = after.users.filter((user) => user.id !== FIXTURES.expired.id);
    assert.deepEqual(otherUsersAfter, otherUsersBefore, 'Grace/restored/active/anonymised fixtures must not change');
  } else {
    assert.equal(result.summary.candidatesCount, 0, 'Run two must find no candidates');
    assert.equal(result.summary.purgedCount, 0, 'Run two must purge nothing');
    assert.equal(result.summary.failedCount, 0, 'Run two must not fail');
    assert.deepEqual(comparableSnapshot(after), comparableSnapshot(before), 'Run two must not change database state');
  }
}

function printSnapshot(snapshot) {
  console.log(JSON.stringify(snapshot, null, 2));
}

async function cleanupFixtures(prisma, target) {
  const result = await prisma.$transaction(async (tx) => {
    const users = await tx.user.findMany({
      where: { id: { in: FIXTURE_USER_IDS } },
      select: { id: true },
    });
    const userIds = users.map((user) => user.id);
    const bookings = await tx.booking.findMany({
      where: { customerId: { in: userIds } },
      select: { id: true },
    });
    const bookingIds = bookings.map((booking) => booking.id);
    const counts = {};

    counts.payments = (await tx.payment.deleteMany({ where: { bookingId: { in: bookingIds } } })).count;
    counts.handoverEvents = (
      await tx.handoverEvent.deleteMany({ where: { bookingId: { in: bookingIds } } })
    ).count;
    counts.pickupAuthorizations = (
      await tx.pickupAuthorization.deleteMany({ where: { bookingId: { in: bookingIds } } })
    ).count;
    counts.supportRequests = (
      await tx.supportRequest.deleteMany({ where: { bookingId: { in: bookingIds } } })
    ).count;
    counts.emailLogs = (
      await tx.emailLog.deleteMany({ where: { bookingId: { in: bookingIds } } })
    ).count;
    counts.bookings = (await tx.booking.deleteMany({ where: { customerId: { in: userIds } } })).count;
    counts.pets = (await tx.pet.deleteMany({ where: { ownerId: { in: userIds } } })).count;
    counts.conversations = (
      await tx.conversation.deleteMany({ where: { userId: { in: userIds } } })
    ).count;
    counts.emailOutbox = (
      await tx.emailOutbox.deleteMany({ where: { userId: { in: userIds } } })
    ).count;
    counts.authTokens = (
      await tx.authToken.deleteMany({ where: { userId: { in: userIds } } })
    ).count;
    counts.sessions = (await tx.session.deleteMany({ where: { userId: { in: userIds } } })).count;
    counts.auditEvents = (
      await tx.auditEvent.deleteMany({
        where: {
          OR: [
            { entityId: { in: userIds } },
            { note: { contains: FIXTURE_AUDIT_MARKER } },
          ],
        },
      })
    ).count;
    counts.users = (await tx.user.deleteMany({ where: { id: { in: userIds } } })).count;
    return counts;
  });

  console.log(
    JSON.stringify({ command: 'cleanup', target: target.display, removed: result }, null, 2)
  );
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (!command || command === 'help') {
    console.log(USAGE);
    if (!command) {
      process.exitCode = 1;
    }
    return;
  }
  if (!['seed', 'verify', 'run-one', 'run-two', 'cleanup'].includes(command)) {
    fail(`Unknown command: ${command}`);
  }

  const target = assertSafeTarget(options);
  const prisma = new PrismaClient({
    datasources: { db: { url: process.env.DATABASE_URL } },
  });

  try {
    if (command === 'seed') {
      await seedFixtures(prisma);
      const snapshot = await captureSnapshot(prisma, target, 'seed');
      printSnapshot(snapshot);
      return;
    }
    if (command === 'verify') {
      const fixtureCount = await prisma.user.count({
        where: { id: { startsWith: FIXTURE_ID_PREFIX } },
      });
      if (fixtureCount === 0) {
        fail('No purge fixtures found. Run seed first.');
      }
      const snapshot = await captureSnapshot(prisma, target, 'verify');
      printSnapshot(snapshot);
      return;
    }
    if (command === 'cleanup') {
      await cleanupFixtures(prisma, target);
      return;
    }
    await runEvidence(prisma, target, command);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
});
