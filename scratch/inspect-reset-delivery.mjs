import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

function parseEnv(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

const env = {
  ...parseEnv(path.resolve(process.cwd(), '.env')),
  ...parseEnv(path.resolve(process.cwd(), '.env.local')),
};

console.log(
  'ENV_STATUS:',
  JSON.stringify({
    SMTP_HOST: env.SMTP_HOST || 'unset',
    SMTP_PORT: env.SMTP_PORT || 'unset',
    SMTP_SECURE: env.SMTP_SECURE || 'unset',
    SMTP_USER_SET: Boolean(env.SMTP_USER),
    SMTP_PASS_SET: Boolean(env.SMTP_PASS),
    EMAIL_FROM: env.EMAIL_FROM || 'unset',
    EMAIL_ALLOWLIST_COUNT: env.EMAIL_ALLOWLIST
      ? env.EMAIL_ALLOWLIST.split(',').filter(Boolean).length
      : 0,
    EMAIL_ALLOWLIST_HAS_WILDCARD: Boolean(
      env.EMAIL_ALLOWLIST && env.EMAIL_ALLOWLIST.includes('*')
    ),
    INNGEST_EVENT_KEY_SET: Boolean(env.INNGEST_EVENT_KEY),
    INNGEST_SIGNING_KEY_SET: Boolean(env.INNGEST_SIGNING_KEY),
    INNGEST_DEV: env.INNGEST_DEV || 'unset',
    INNGEST_BASE_URL: env.INNGEST_BASE_URL || 'unset',
  })
);

if (env.DATABASE_URL) process.env.DATABASE_URL = env.DATABASE_URL;
const prisma = new PrismaClient();
try {
  const outbox = await prisma.emailOutbox.findMany({
    orderBy: { createdAt: 'desc' },
    take: 8,
    select: {
      id: true,
      toEmail: true,
      status: true,
      attempts: true,
      lastError: true,
      scheduledAt: true,
      sentAt: true,
      createdAt: true,
    },
  });
  const tokens = await prisma.authToken.findMany({
    where: { purpose: 'PASSWORD_RESET' },
    orderBy: { createdAt: 'desc' },
    take: 8,
    select: {
      id: true,
      userId: true,
      purpose: true,
      expiresAt: true,
      usedAt: true,
      createdAt: true,
    },
  });
  const rateLimits = await prisma.rateLimit.findMany({
    where: { key: { startsWith: 'password_reset' } },
    orderBy: { windowStart: 'desc' },
    take: 8,
    select: {
      key: true,
      count: true,
      windowStart: true,
    },
  });

  const allowlist = (env.EMAIL_ALLOWLIST || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  console.log(
    'RECENT_OUTBOX:',
    JSON.stringify(
      outbox.map((o) => ({
        id: o.id,
        recipientDomain: o.toEmail.split('@')[1] || null,
        inAllowlist: allowlist.includes('*') || allowlist.includes(o.toEmail.toLowerCase()),
        status: o.status,
        attempts: o.attempts,
        lastError: o.lastError,
        scheduledAt: o.scheduledAt,
        sentAt: o.sentAt,
        createdAt: o.createdAt,
      }))
    )
  );
  console.log('RECENT_RESET_TOKENS:', JSON.stringify(tokens));
  console.log(
    'RESET_RATELIMITS:',
    JSON.stringify(
      rateLimits.map((r) => ({
        scope: r.key.split(':').slice(0, 2).join(':'),
        count: r.count,
        windowStart: r.windowStart,
      }))
    )
  );
} finally {
  await prisma.$disconnect();
}
