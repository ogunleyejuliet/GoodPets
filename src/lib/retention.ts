import prisma from '@/lib/prisma';
import { RATE_LIMIT_RETENTION_HOURS } from '@/lib/rate-limit';
import {
  ANONYMISED_PERSON_NAME,
  ANONYMISED_PET_NAME,
  ANONYMISED_PHONE,
  ANONYMISED_SUPPORT_MESSAGE,
} from '@/lib/privacy-redaction';

export const RETENTION_BATCH_SIZE = 100;
export const RETENTION_MAX_BATCHES = 5;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export const CLOSED_BOOKING_STATUSES = ['COMPLETED', 'NO_SHOW', 'EXPIRED'] as const;
export const ACTIVE_BOOKING_STATUSES = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'NEEDS_ATTENTION',
] as const;

export interface RetentionCutoffs {
  unverifiedAccounts: Date;
  sessions: Date;
  authTokens: Date;
  terminalOutbox: Date;
  rateLimits: Date;
  webhookEvents: Date;
  conversations: Date;
  completedServiceData: Date;
  resolvedSupport: Date;
  emailLogs: Date;
}

export interface RetentionTableResult {
  table: string;
  count: number;
  batches: number;
  error?: string;
}

export interface RetentionRunResult {
  success: boolean;
  startedAt: string;
  finishedAt: string;
  cutoffs: Record<keyof RetentionCutoffs, string>;
  tables: RetentionTableResult[];
  totalAffected: number;
}

function daysBefore(date: Date, days: number): Date {
  return new Date(date.getTime() - days * DAY_MS);
}

function hoursBefore(date: Date, hours: number): Date {
  return new Date(date.getTime() - hours * HOUR_MS);
}

export function getRetentionCutoffs(now: Date = new Date()): RetentionCutoffs {
  return {
    unverifiedAccounts: daysBefore(now, 7),
    sessions: daysBefore(now, 7),
    authTokens: daysBefore(now, 7),
    terminalOutbox: daysBefore(now, 7),
    rateLimits: hoursBefore(now, RATE_LIMIT_RETENTION_HOURS),
    webhookEvents: daysBefore(now, 90),
    conversations: now,
    completedServiceData: daysBefore(now, 183),
    resolvedSupport: daysBefore(now, 183),
    emailLogs: daysBefore(now, 183),
  };
}

export function isClosedBooking(booking: {
  status?: string | null;
  endDate?: Date | string | null;
}): boolean {
  if (!booking || !booking.endDate || !booking.status) return false;
  return (CLOSED_BOOKING_STATUSES as readonly string[]).includes(booking.status);
}

export function isServiceCompletedBefore(
  booking: { status?: string | null; endDate?: Date | string | null },
  cutoff: Date
): boolean {
  if (!isClosedBooking(booking)) return false;
  return new Date(booking.endDate as Date | string).getTime() < cutoff.getTime();
}

export function isActiveBooking(
  booking: {
    status?: string | null;
    endDate?: Date | string | null;
  },
  now: Date = new Date()
): boolean {
  if (!booking) return false;
  if (booking.status && (ACTIVE_BOOKING_STATUSES as readonly string[]).includes(booking.status)) {
    return true;
  }
  return booking.endDate ? new Date(booking.endDate).getTime() >= now.getTime() : false;
}

export function isRestorableAccount(
  account: {
    deletionRequestedAt?: Date | string | null;
    anonymizedAt?: Date | string | null;
    scheduledPurgeAt?: Date | string | null;
  } | null,
  now: Date = new Date()
): boolean {
  if (!account) return false;
  return (
    account.deletionRequestedAt != null &&
    account.anonymizedAt == null &&
    account.scheduledPurgeAt != null &&
    new Date(account.scheduledPurgeAt).getTime() > now.getTime()
  );
}

function nonRestorableUserWhere(now: Date) {
  return {
    is: {
      OR: [
        { deletionRequestedAt: null },
        { anonymizedAt: { not: null } },
        { scheduledPurgeAt: { lte: now } },
      ],
    },
  };
}

function serviceCompletionBookingWhere(cutoff: Date) {
  return {
    status: { in: [...CLOSED_BOOKING_STATUSES] },
    endDate: { lt: cutoff },
  };
}

interface BatchOutcome {
  count: number;
  batches: number;
}

async function deleteIdBatches(
  model: any,
  where: any,
  maxBatches: number = RETENTION_MAX_BATCHES
): Promise<BatchOutcome> {
  if (!model || typeof model.findMany !== 'function' || typeof model.deleteMany !== 'function') {
    return { count: 0, batches: 0 };
  }

  let count = 0;
  let batches = 0;

  while (batches < maxBatches) {
    const rows = await model.findMany({
      where,
      select: { id: true },
      orderBy: { id: 'asc' },
      take: RETENTION_BATCH_SIZE,
    });
    if (!rows.length) break;

    const ids = rows.map((row: { id: string }) => row.id);
    const result = await model.deleteMany({
      where: { AND: [where, { id: { in: ids } }] },
    });
    count += Number(result?.count ?? 0);
    batches += 1;

    if (rows.length < RETENTION_BATCH_SIZE) break;
  }

  return { count, batches };
}

async function updateIdBatches(
  model: any,
  where: any,
  data: any,
  maxBatches: number = RETENTION_MAX_BATCHES
): Promise<BatchOutcome> {
  if (!model || typeof model.findMany !== 'function' || typeof model.updateMany !== 'function') {
    return { count: 0, batches: 0 };
  }

  let count = 0;
  let batches = 0;

  while (batches < maxBatches) {
    const rows = await model.findMany({
      where,
      select: { id: true },
      orderBy: { id: 'asc' },
      take: RETENTION_BATCH_SIZE,
    });
    if (!rows.length) break;

    const ids = rows.map((row: { id: string }) => row.id);
    const result = await model.updateMany({
      where: { AND: [where, { id: { in: ids } }] },
      data,
    });
    count += Number(result?.count ?? 0);
    batches += 1;

    if (rows.length < RETENTION_BATCH_SIZE) break;
  }

  return { count, batches };
}

async function cleanupUnverifiedAccounts(
  db: any,
  cutoffs: RetentionCutoffs,
  maxBatches: number
): Promise<BatchOutcome> {
  const where = {
    role: 'CUSTOMER',
    emailVerified: null,
    createdAt: { lte: cutoffs.unverifiedAccounts },
    deletionRequestedAt: null,
    anonymizedAt: null,
    bookings: { none: {} },
    pets: { none: {} },
    supportRequests: { none: {} },
    conversations: { none: {} },
    closuresCreated: { none: {} },
    pickupAuthorizationsGranted: { none: {} },
    pickupAuthorizationsRevoked: { none: {} },
    handoverEvents: { none: {} },
    auditEvents: { none: {} },
    knowledgeDocumentsPublished: { none: {} },
  };

  if (
    !db.user ||
    typeof db.user.findMany !== 'function' ||
    typeof db.user.deleteMany !== 'function'
  ) {
    return { count: 0, batches: 0 };
  }

  let count = 0;
  let batches = 0;

  while (batches < maxBatches) {
    const rows = await db.user.findMany({
      where,
      select: { id: true, email: true },
      orderBy: { id: 'asc' },
      take: RETENTION_BATCH_SIZE,
    });
    if (!rows.length) break;

    const ids = rows.map((row: { id: string }) => row.id);
    const emails = rows.map((row: { email: string }) => row.email);

    // Unverified accounts cannot use customer features. Their verification email
    // logs are temporary sign-up evidence, not booking or financial records.
    if (db.emailLog?.deleteMany) {
      await db.emailLog.deleteMany({
        where: { OR: [{ userId: { in: ids } }, { toEmail: { in: emails } }] },
      });
    }

    const result = await db.user.deleteMany({
      where: { AND: [where, { id: { in: ids } }] },
    });
    count += Number(result?.count ?? 0);
    batches += 1;

    if (rows.length < RETENTION_BATCH_SIZE) break;
  }

  return { count, batches };
}

async function cleanupWebhookEvents(
  db: any,
  cutoffs: RetentionCutoffs,
  maxBatches: number
): Promise<BatchOutcome> {
  if (!db.webhookEvent?.findMany || !db.webhookEvent?.deleteMany) {
    return { count: 0, batches: 0 };
  }

  const baseWhere = {
    status: { in: ['PROCESSED', 'IGNORED', 'FAILED'] },
    receivedAt: { lte: cutoffs.webhookEvents },
  };

  let cursor: string | undefined;
  let count = 0;
  let batches = 0;

  while (batches < maxBatches) {
    const rows = await db.webhookEvent.findMany({
      where: baseWhere,
      select: { id: true, reference: true },
      orderBy: { id: 'asc' },
      take: RETENTION_BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!rows.length) break;

    const protectedReferences = new Set<string>();
    for (const row of rows) {
      if (!row.reference) continue;
      const initiated = await db.payment.findFirst({
        where: { reference: row.reference, status: 'INITIATED' },
        select: { id: true },
      });
      if (initiated) protectedReferences.add(row.reference);
    }

    const eligibleIds = rows
      .filter((row: { reference: string | null }) => !row.reference || !protectedReferences.has(row.reference))
      .map((row: { id: string }) => row.id);

    if (eligibleIds.length > 0) {
      const result = await db.webhookEvent.deleteMany({
        where: { AND: [baseWhere, { id: { in: eligibleIds } }] },
      });
      count += Number(result?.count ?? 0);
    }

    cursor = rows[rows.length - 1].id;
    batches += 1;
    if (rows.length < RETENTION_BATCH_SIZE) break;
  }

  return { count, batches };
}

async function redactDeferredPets(
  db: any,
  cutoffs: RetentionCutoffs,
  maxBatches: number
): Promise<BatchOutcome> {
  const where = {
    owner: { is: { anonymizedAt: { not: null } } },
    bookings: {
      none: {
        OR: [
          { status: { in: [...ACTIVE_BOOKING_STATUSES] } },
          { endDate: { gte: cutoffs.completedServiceData } },
        ],
      },
    },
    name: { not: ANONYMISED_PET_NAME },
  };
  return await updateIdBatches(
    db.pet,
    where,
    { name: ANONYMISED_PET_NAME, breed: null, careNotes: null },
    maxBatches
  );
}

export async function runRetentionCleanup(options?: {
  now?: Date;
  db?: typeof prisma;
  maxBatches?: number;
}): Promise<RetentionRunResult> {
  const now = options?.now ?? new Date();
  const cutoffs = getRetentionCutoffs(now);
  const maxBatches = Math.max(1, options?.maxBatches ?? RETENTION_MAX_BATCHES);
  const startedAt = new Date();
  const tables: RetentionTableResult[] = [];

  const db: any = options?.db ?? prisma;

  const runWithDb = async (
    table: string,
    operation: () => Promise<BatchOutcome>
  ): Promise<void> => {
    try {
      const outcome = await operation();
      tables.push({ table, count: outcome.count, batches: outcome.batches });
    } catch (error: any) {
      tables.push({
        table,
        count: 0,
        batches: 0,
        error: typeof error?.code === 'string' ? error.code : 'RETENTION_ERROR',
      });
    }
  };

  await runWithDb('User-unverified', () =>
    cleanupUnverifiedAccounts(db, cutoffs, maxBatches)
  );
  await runWithDb('Session-expired', () =>
    deleteIdBatches(db.session, {
      expiresAt: { lte: cutoffs.sessions },
    }, maxBatches)
  );
  await runWithDb('AuthToken-expired', () =>
    deleteIdBatches(db.authToken, {
      OR: [
        { expiresAt: { lte: cutoffs.authTokens } },
        { usedAt: { lte: cutoffs.authTokens } },
      ],
    }, maxBatches)
  );
  await runWithDb('EmailOutbox-terminal', () =>
    deleteIdBatches(db.emailOutbox, {
      OR: [
        { status: 'SENT', sentAt: { lte: cutoffs.terminalOutbox } },
        {
          status: 'FAILED',
          attempts: { gte: 3 },
          updatedAt: { lte: cutoffs.terminalOutbox },
        },
      ],
    }, maxBatches)
  );
  await runWithDb('RateLimit-expired', () =>
    deleteIdBatches(db.rateLimit, {
      windowStart: { lt: cutoffs.rateLimits },
    }, maxBatches)
  );
  await runWithDb('WebhookEvent-terminal', () =>
    cleanupWebhookEvents(db, cutoffs, maxBatches)
  );
  await runWithDb('Conversation-expired', () =>
    deleteIdBatches(db.conversation, {
      expiresAt: { lte: cutoffs.conversations },
    }, maxBatches)
  );
  await runWithDb('Booking-snapshot-completed', () =>
    updateIdBatches(
      db.booking,
      {
        ...serviceCompletionBookingWhere(cutoffs.completedServiceData),
        customer: nonRestorableUserWhere(now),
        petNameSnapshot: { not: ANONYMISED_PET_NAME },
      },
      { petNameSnapshot: ANONYMISED_PET_NAME },
      maxBatches
    )
  );
  await runWithDb('PickupAuthorization-completed', () =>
    updateIdBatches(
      db.pickupAuthorization,
      {
        booking: {
          ...serviceCompletionBookingWhere(cutoffs.completedServiceData),
          customer: nonRestorableUserWhere(now),
        },
        OR: [
          { fullName: { not: ANONYMISED_PERSON_NAME } },
          { phone: { not: ANONYMISED_PHONE } },
          { verificationNote: { not: null } },
          { revocationNote: { not: null } },
        ],
      },
      {
        fullName: ANONYMISED_PERSON_NAME,
        phone: ANONYMISED_PHONE,
        verificationNote: null,
        revocationNote: null,
      },
      maxBatches
    )
  );
  await runWithDb('HandoverEvent-note-completed', () =>
    updateIdBatches(
      db.handoverEvent,
      {
        note: { not: null },
        booking: {
          ...serviceCompletionBookingWhere(cutoffs.completedServiceData),
          customer: nonRestorableUserWhere(now),
        },
      },
      { note: null },
      maxBatches
    )
  );
  await runWithDb('SupportRequest-resolved', () =>
    deleteIdBatches(
      db.supportRequest,
      {
        status: 'RESOLVED',
        resolvedAt: { lte: cutoffs.resolvedSupport },
        OR: [{ userId: null }, { user: nonRestorableUserWhere(now) }],
      },
      maxBatches
    )
  );
  await runWithDb('EmailLog-terminal', () =>
    deleteIdBatches(
      db.emailLog,
      {
        createdAt: { lte: cutoffs.emailLogs },
        OR: [
          { status: 'SENT' },
          { status: 'FAILED', attempts: { gte: 4 } },
        ],
        AND: [
          {
            OR: [
              { userId: null },
              { user: nonRestorableUserWhere(now) },
            ],
          },
        ],
      },
      maxBatches
    )
  );
  await runWithDb('Pet-deferred-anonymisation', () =>
    redactDeferredPets(db, cutoffs, maxBatches)
  );

  const finishedAt = new Date();
  const totalAffected = tables.reduce((sum, table) => sum + table.count, 0);

  return {
    success: tables.every((table) => !table.error),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    cutoffs: {
      unverifiedAccounts: cutoffs.unverifiedAccounts.toISOString(),
      sessions: cutoffs.sessions.toISOString(),
      authTokens: cutoffs.authTokens.toISOString(),
      terminalOutbox: cutoffs.terminalOutbox.toISOString(),
      rateLimits: cutoffs.rateLimits.toISOString(),
      webhookEvents: cutoffs.webhookEvents.toISOString(),
      conversations: cutoffs.conversations.toISOString(),
      completedServiceData: cutoffs.completedServiceData.toISOString(),
      resolvedSupport: cutoffs.resolvedSupport.toISOString(),
      emailLogs: cutoffs.emailLogs.toISOString(),
    },
    tables,
    totalAffected,
  };
}
