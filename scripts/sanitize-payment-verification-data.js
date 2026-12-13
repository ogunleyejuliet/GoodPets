const { PrismaClient, Prisma } = require('@prisma/client');

const CONFIRMATION = 'SANITIZE_PAYMENT_VERIFICATION_DATA';
const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 1000;

function parseArgs(argv) {
  const args = { apply: false, batchSize: DEFAULT_BATCH_SIZE, limit: Infinity };
  for (const raw of argv) {
    if (raw === '--dry-run') args.apply = false;
    if (raw === '--apply') args.apply = true;
    if (raw.startsWith('--batch-size=')) {
      const value = Number(raw.slice('--batch-size='.length));
      if (!Number.isInteger(value) || value < 1) throw new Error('Invalid batch size');
      args.batchSize = Math.min(value, MAX_BATCH_SIZE);
    }
    if (raw.startsWith('--limit=')) {
      const value = Number(raw.slice('--limit='.length));
      if (!Number.isInteger(value) || value < 1) throw new Error('Invalid limit');
      args.limit = value;
    }
  }
  return args;
}

function normaliseGatewayResponse(status) {
  switch (status) {
    case 'success':
      return 'Successful';
    case 'failed':
      return 'Failed';
    case 'abandoned':
      return 'Abandoned';
    case 'pending':
      return 'Pending';
    default:
      return typeof status === 'string' && status.length > 0 ? status : null;
  }
}

function toMinimalSummary(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = typeof value.id === 'string' || typeof value.id === 'number' ? value.id : null;
  const status = typeof value.status === 'string' && value.status.length > 0 ? value.status : null;
  return {
    id,
    status,
    reference: typeof value.reference === 'string' && value.reference.length > 0 ? value.reference : null,
    amount: typeof value.amount === 'number' && Number.isFinite(value.amount) ? value.amount : null,
    currency: typeof value.currency === 'string' && value.currency.length > 0 ? value.currency : null,
    paid_at: typeof value.paid_at === 'string' && value.paid_at.length > 0 ? value.paid_at : null,
    channel: typeof value.channel === 'string' && value.channel.length > 0 ? value.channel : null,
    gateway_response: normaliseGatewayResponse(status),
  };
}

const MINIMAL_SUMMARY_KEYS = [
  'id',
  'status',
  'reference',
  'amount',
  'currency',
  'paid_at',
  'channel',
  'gateway_response',
];

function isAlreadyMinimalSummary(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (
    keys.length !== MINIMAL_SUMMARY_KEYS.length ||
    !MINIMAL_SUMMARY_KEYS.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  ) {
    return false;
  }
  const expected = toMinimalSummary(value);
  return MINIMAL_SUMMARY_KEYS.every((key) => value[key] === expected[key]);
}

function requireSafeEnvironment(apply) {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required');
  }
  if (!apply) return;
  if (process.env.PAYMENT_BACKFILL_CONFIRM !== CONFIRMATION) {
    throw new Error(`Set PAYMENT_BACKFILL_CONFIRM=${CONFIRMATION} to apply changes`);
  }
  if (process.env.NODE_ENV === 'production' && process.env.PAYMENT_BACKFILL_ALLOW_PRODUCTION !== 'YES') {
    throw new Error('Refusing production changes without PAYMENT_BACKFILL_ALLOW_PRODUCTION=YES');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  requireSafeEnvironment(args.apply);

  const prisma = new PrismaClient();
  let scanned = 0;
  let eligible = 0;
  let updated = 0;

  try {
    let cursor = null;
    while (scanned < args.limit) {
      const remaining = args.limit === Infinity ? args.batchSize : Math.min(args.batchSize, args.limit - scanned);
      const rows = await prisma.payment.findMany({
        where: {
          OR: [{ verifySummary: { not: Prisma.DbNull } }, { accessCode: { not: null } }],
        },
        select: { id: true, verifySummary: true, accessCode: true },
        orderBy: { id: 'asc' },
        take: remaining,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (rows.length === 0) break;

      scanned += rows.length;
      cursor = rows[rows.length - 1].id;

      const pending = rows
        .map((row) => {
          const needsSummary =
            row.verifySummary != null && !isAlreadyMinimalSummary(row.verifySummary);
          const needsAccessCode = row.accessCode !== null;
          if (!needsSummary && !needsAccessCode) return null;
          return {
            id: row.id,
            data: {
              verifySummary:
                row.verifySummary == null ? Prisma.DbNull : toMinimalSummary(row.verifySummary),
              accessCode: null,
            },
          };
        })
        .filter(Boolean);

      eligible += pending.length;

      if (args.apply && pending.length > 0) {
        await prisma.$transaction(
          pending.map((row) =>
            prisma.payment.update({
              where: { id: row.id },
              data: {
                verifySummary: row.data.verifySummary,
                accessCode: row.data.accessCode,
              },
            })
          )
        );
        updated += pending.length;
      }

      if (rows.length < remaining) break;
    }

    console.log(
      JSON.stringify(
        {
          mode: args.apply ? 'apply' : 'dry-run',
          scanned,
          eligible,
          updated,
          batchSize: args.batchSize,
          limit: args.limit === Infinity ? null : args.limit,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`Payment backfill refused: ${error.message}`);
  process.exitCode = 1;
});
