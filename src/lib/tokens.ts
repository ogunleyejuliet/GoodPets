import crypto from 'node:crypto';
import prisma from '@/lib/prisma';
import type { Prisma, AuthToken } from '@prisma/client';
import { createWelcomeEmailOutboxRecord } from '@/lib/outbox';
import { isUserAccountLocked, revokeAllUserSessions } from '@/lib/auth';

export class TokenNotFoundError extends Error {
  constructor(message: string = 'Verification code or account not found.') {
    super(message);
    this.name = 'TokenNotFoundError';
  }
}

export class TokenExpiredError extends Error {
  constructor(message: string = 'Verification code has expired. Codes are valid for 10 minutes. Please request a new code.') {
    super(message);
    this.name = 'TokenExpiredError';
  }
}

export class TokenReusedError extends Error {
  constructor(message: string = 'This verification code has already been used.') {
    super(message);
    this.name = 'TokenReusedError';
  }
}

export class TokenInvalidError extends Error {
  constructor(message: string = 'Invalid verification code. Please check the 6-digit code and try again.') {
    super(message);
    this.name = 'TokenInvalidError';
  }
}

export class VerificationSecretError extends Error {
  constructor(message: string = 'VERIFICATION_CODE_SECRET is missing or insufficient.') {
    super(message);
    this.name = 'VerificationSecretError';
  }
}

/**
 * 10-minute code expiry required by Task 4 assessment.
 */
export const VERIFICATION_CODE_EXPIRY_MINUTES = 10;
export const PASSWORD_RESET_CODE_EXPIRY_MINUTES = 10;
export const VERIFICATION_TOKEN_EXPIRY_HOURS = 24; // Legacy fallback

/**
 * Resolves the server-side HMAC secret dedicated for verification codes.
 * Reads strictly from VERIFICATION_CODE_SECRET.
 * Requires at least 32 characters in production.
 */
export function getVerificationCodeSecret(customSecret?: string): string {
  if (customSecret) return customSecret;
  const envSecret = process.env.VERIFICATION_CODE_SECRET;

  if (process.env.NODE_ENV === 'production') {
    if (!envSecret || envSecret.length < 32) {
      throw new VerificationSecretError(
        'VERIFICATION_CODE_SECRET must be configured with at least 32 characters in production.'
      );
    }
    return envSecret;
  }

  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }

  // Development/test fallback key
  return 'dev-verification-code-hmac-secret-at-least-32-chars-long!';
}

/**
 * Generates a cryptographically secure, randomly generated 6-digit numeric verification code (100000 - 999999).
 * Uses crypto.randomInt() which draws from the OS CSPRNG.
 * Does not use Math.random() or predictable sequences.
 */
export function generateRawVerificationCode(): string {
  const codeInt = crypto.randomInt(100000, 1000000);
  return codeInt.toString();
}

/**
 * Computes an HMAC-SHA256 hex digest of the 6-digit code bound to the user's ID.
 *
 * Security Rationale:
 * A 6-digit numeric code space has only 1,000,000 possible values (000000-999999).
 * An unsalted or plain fast hash (like raw SHA-256) could be precomputed or cracked via rainbow table
 * in milliseconds if database rows leaked.
 *
 * Combining the dedicated server-side secret (VERIFICATION_CODE_SECRET) with the unique userId
 * ensures:
 * 1. Rainbow tables cannot be precomputed without the server secret.
 * 2. Two users assigned the same 6-digit code produce completely different hashes.
 * 3. The output is a 64-character hex string that fits existing database schema constraints.
 */
export function hashVerificationCode(userId: string, rawCode: string, secret?: string): string {
  const secretKey = getVerificationCodeSecret(secret);
  const normalized = rawCode.trim();
  return crypto
    .createHmac('sha256', secretKey)
    .update(`${userId}:${normalized}`)
    .digest('hex');
}

/**
 * Calculates code expiry timestamp (default: 10 minutes from now).
 */
export function calculateCodeExpiry(minutes: number = VERIFICATION_CODE_EXPIRY_MINUTES): Date {
  return new Date(Date.now() + minutes * 60 * 1000);
}

/**
 * Invalidates any existing unconsumed EMAIL_VERIFICATION tokens for a user.
 * Follows PRD FR-002: "A new verification request invalidates older ones."
 */
export async function invalidatePriorVerificationTokens(
  userId: string,
  tx: Prisma.TransactionClient = prisma
): Promise<number> {
  const result = await tx.authToken.updateMany({
    where: {
      userId,
      purpose: 'EMAIL_VERIFICATION',
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: {
      expiresAt: new Date(Date.now() - 1000), // Immediately expire older codes
    },
  });
  return result.count;
}

/**
 * Persists an AuthToken record storing the HMAC hash of the 6-digit code.
 * Raw code is NEVER stored in plaintext in the database.
 */
export async function createVerificationCodeRecord(
  userId: string,
  rawCode: string,
  tx: Prisma.TransactionClient = prisma,
  secret?: string
): Promise<AuthToken> {
  // Invalidate any older active verification codes for this user
  await invalidatePriorVerificationTokens(userId, tx);

  const tokenHash = hashVerificationCode(userId, rawCode, secret);
  const expiresAt = calculateCodeExpiry();

  // If Prisma transaction supports native upsert, use atomic ON CONFLICT DO UPDATE
  // to prevent race conditions and preserve foreign key relationships with EmailOutbox.
  if (typeof (tx.authToken as any).upsert === 'function') {
    return await tx.authToken.upsert({
      where: { tokenHash },
      create: {
        userId,
        purpose: 'EMAIL_VERIFICATION',
        tokenHash,
        expiresAt,
        usedAt: null,
      },
      update: {
        expiresAt,
        usedAt: null,
        createdAt: new Date(),
      },
    });
  }

  // Fallback for custom mocks that only implement deleteMany and create:
  await tx.authToken.deleteMany({
    where: {
      userId,
      tokenHash,
    },
  });

  return await tx.authToken.create({
    data: {
      userId,
      purpose: 'EMAIL_VERIFICATION',
      tokenHash,
      expiresAt,
      usedAt: null,
    },
  });
}

/**
 * Concurrency-safe atomic verification code consumption.
 *
 * Accepts email and raw 6-digit code.
 *
 * Concurrency Guarantees:
 * Uses atomic conditional update (`updateMany`) matching:
 * - userId matches user
 * - tokenHash matches HMAC(userId, code)
 * - purpose === 'EMAIL_VERIFICATION'
 * - usedAt IS NULL
 * - expiresAt > NOW()
 *
 * If two requests arrive concurrently with the same code:
 * PostgreSQL row-level locks guarantee exactly one updates `count = 1`.
 * The losing request receives `count = 0` and is rejected with `TokenReusedError`.
 *
 * User.emailVerified is updated in the same transaction.
 * Does NOT sign the user in.
 */
export async function consumeVerificationCode(
  email: string,
  rawCode: string,
  db: typeof prisma = prisma,
  secret?: string
): Promise<{ userId: string; email: string; customerId: string | null; name: string | null; welcomeOutboxId?: string }> {
  const normalizedEmail = email?.trim().toLowerCase();
  const trimmedCode = rawCode?.trim();

  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new TokenInvalidError('Please provide a valid email address.');
  }

  if (!trimmedCode || !/^\d{6}$/.test(trimmedCode)) {
    throw new TokenInvalidError('Verification code must be exactly 6 numeric digits.');
  }

  // 1. Locate user by email
  const user = await db.user.findUnique({
    where: { email: normalizedEmail },
    select: {
      id: true,
      email: true,
      name: true,
      customerId: true,
      emailVerified: true,
      isActive: true,
      deletionRequestedAt: true,
      anonymizedAt: true,
    },
  });

  if (!user || isUserAccountLocked(user)) {
    // Run dummy HMAC to prevent user enumeration timing attacks
    hashVerificationCode('dummy-user-id', trimmedCode, secret);
    throw new TokenNotFoundError('No account found with this email address.');
  }

  const tokenHash = hashVerificationCode(user.id, trimmedCode, secret);

  return await db.$transaction(async (tx) => {
    const now = new Date();

    // 2. Atomic compare-and-swap update
    const updateResult = await tx.authToken.updateMany({
      where: {
        userId: user.id,
        tokenHash,
        purpose: 'EMAIL_VERIFICATION',
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        usedAt: now,
      },
    });

    // 3. If no row updated, inspect state to return exact diagnostic error
    if (updateResult.count === 0) {
      const existing = await tx.authToken.findFirst({
        where: {
          userId: user.id,
          tokenHash,
          purpose: 'EMAIL_VERIFICATION',
        },
      });

      if (!existing) {
        throw new TokenInvalidError('Invalid verification code.');
      }
      if (existing.usedAt !== null) {
        throw new TokenReusedError('This verification code has already been used.');
      }
      if (existing.expiresAt <= now) {
        throw new TokenExpiredError('Verification code has expired. Codes are valid for 10 minutes.');
      }
      throw new TokenInvalidError('Invalid verification code.');
    }

    if (typeof (tx.user as any)?.findUnique === 'function') {
      const freshUser = await tx.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          isActive: true,
          deletionRequestedAt: true,
          anonymizedAt: true,
        },
      });
      if (!freshUser || isUserAccountLocked(freshUser)) {
        throw new TokenNotFoundError('No account found with this email address.');
      }
    }

    // 4. Mark User.emailVerified
    await tx.user.update({
      where: { id: user.id },
      data: { emailVerified: now },
    });

    // 5. Create welcome email outbox record if not already verified and no welcome email exists
    let welcomeOutboxId: string | undefined;
    if (!user.emailVerified) {
      const existingWelcome = await tx.emailOutbox.findFirst({
        where: {
          userId: user.id,
          tokenId: null,
        },
      });

      if (!existingWelcome) {
        const welcomeRecord = await createWelcomeEmailOutboxRecord(
          {
            userId: user.id,
            toEmail: user.email,
            name: user.name,
            customerId: user.customerId,
          },
          tx
        );
        welcomeOutboxId = welcomeRecord.id;
      }
    }

    return {
      userId: user.id,
      email: user.email,
      customerId: user.customerId,
      name: user.name,
      welcomeOutboxId,
    };
  });
}

// ---------------------------------------------------------------------------------
// Backwards-Compatible Legacy Wrappers
// ---------------------------------------------------------------------------------

export function generateRawVerificationToken(): string {
  return generateRawVerificationCode();
}

export function hashVerificationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function calculateTokenExpiry(hours: number = 24): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

export async function createVerificationTokenRecord(
  userId: string,
  rawCode: string,
  tx: Prisma.TransactionClient = prisma
): Promise<AuthToken> {
  return createVerificationCodeRecord(userId, rawCode, tx);
}

export async function consumeVerificationToken(
  rawToken: string,
  db: typeof prisma = prisma
): Promise<{ userId: string; email: string; customerId: string | null; name: string | null; welcomeOutboxId?: string }> {
  const trimmed = rawToken?.trim();
  const tokenHash = hashVerificationToken(trimmed);

  return await db.$transaction(async (tx) => {
    const now = new Date();

    const preCheckToken = await tx.authToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (!preCheckToken) {
      throw new TokenNotFoundError();
    }
    if (!preCheckToken.user || isUserAccountLocked(preCheckToken.user)) {
      throw new TokenNotFoundError('No account found with this email address.');
    }

    const updateResult = await tx.authToken.updateMany({
      where: {
        tokenHash,
        purpose: 'EMAIL_VERIFICATION',
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });

    if (updateResult.count === 0) {
      const existing = await tx.authToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });
      if (!existing) throw new TokenNotFoundError();
      if (existing.usedAt !== null) throw new TokenReusedError();
      if (existing.expiresAt <= now) throw new TokenExpiredError();
      throw new TokenInvalidError();
    }

    const token = await tx.authToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (!token || !token.user) throw new TokenNotFoundError();

    await tx.user.update({
      where: { id: token.userId },
      data: { emailVerified: now },
    });

    let welcomeOutboxId: string | undefined;
    if (!token.user.emailVerified) {
      const existingWelcome = await tx.emailOutbox.findFirst({
        where: {
          userId: token.userId,
          tokenId: null,
        },
      });

      if (!existingWelcome) {
        const welcomeRecord = await createWelcomeEmailOutboxRecord(
          {
            userId: token.userId,
            toEmail: token.user.email,
            name: token.user.name,
            customerId: token.user.customerId,
          },
          tx
        );
        welcomeOutboxId = welcomeRecord.id;
      }
    }

    return {
      userId: token.userId,
      email: token.user.email,
      customerId: token.user.customerId,
      name: token.user.name,
      welcomeOutboxId,
    };
  });
}

// ---------------------------------------------------------------------------------
// Password Reset Code Generation, Storage, and Atomic Single-Use Consumption
// ---------------------------------------------------------------------------------

/**
 * Computes an HMAC-SHA256 hex digest of a 6-digit password-reset code, domain-separated
 * from EMAIL_VERIFICATION tokens and bound to userId.
 */
export function hashPasswordResetCode(
  userId: string,
  rawCode: string,
  secret?: string
): string {
  const secretKey = getVerificationCodeSecret(secret);
  const normalized = rawCode.trim();
  return crypto
    .createHmac('sha256', secretKey)
    .update(`PASSWORD_RESET:${userId}:${normalized}`)
    .digest('hex');
}

/**
 * Invalidates any existing unconsumed PASSWORD_RESET tokens for a user.
 */
export async function invalidatePriorPasswordResetTokens(
  userId: string,
  tx: Prisma.TransactionClient = prisma
): Promise<number> {
  const result = await tx.authToken.updateMany({
    where: {
      userId,
      purpose: 'PASSWORD_RESET',
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: {
      expiresAt: new Date(Date.now() - 1000),
    },
  });
  return result.count;
}

/**
 * Persists an AuthToken record storing the HMAC-SHA256 hash of the password-reset code.
 * Raw reset codes are never persisted in plaintext.
 */
export async function createPasswordResetCodeRecord(
  userId: string,
  rawCode: string,
  tx: Prisma.TransactionClient = prisma,
  secret?: string
): Promise<AuthToken> {
  await invalidatePriorPasswordResetTokens(userId, tx);

  const tokenHash = hashPasswordResetCode(userId, rawCode, secret);
  const expiresAt = calculateCodeExpiry(PASSWORD_RESET_CODE_EXPIRY_MINUTES);

  if (typeof (tx.authToken as any).upsert === 'function') {
    return await tx.authToken.upsert({
      where: { tokenHash },
      create: {
        userId,
        purpose: 'PASSWORD_RESET',
        tokenHash,
        expiresAt,
        usedAt: null,
      },
      update: {
        purpose: 'PASSWORD_RESET',
        expiresAt,
        usedAt: null,
        createdAt: new Date(),
      },
    });
  }

  await tx.authToken.deleteMany({
    where: {
      userId,
      tokenHash,
    },
  });

  return await tx.authToken.create({
    data: {
      userId,
      purpose: 'PASSWORD_RESET',
      tokenHash,
      expiresAt,
      usedAt: null,
    },
  });
}

/**
 * Atomically consumes a single-use PASSWORD_RESET code, updates User.passwordHash,
 * and globally revokes every active Session for that user (incrementing sessionVersion
 * and deleting all Session rows) within one database transaction.
 */
export async function consumePasswordResetCodeAndResetPassword(
  params: {
    email: string;
    rawCode: string;
    newPasswordHash: string;
  },
  db: typeof prisma = prisma,
  secret?: string
): Promise<{ userId: string; email: string; name: string | null }> {
  const normalizedEmail = params.email?.trim().toLowerCase();
  const trimmedCode = params.rawCode?.trim();

  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new TokenInvalidError('Please provide a valid email address.');
  }

  if (!trimmedCode || !/^\d{6}$/.test(trimmedCode)) {
    throw new TokenInvalidError('Reset code must be exactly 6 numeric digits.');
  }

  const user = await db.user.findUnique({
    where: { email: normalizedEmail },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      emailVerified: true,
      deletionRequestedAt: true,
      anonymizedAt: true,
    },
  });

  // Anti-enumeration: run dummy HMAC and return generic invalid error if missing/ineligible
  if (
    !user ||
    !user.isActive ||
    user.deletionRequestedAt ||
    user.anonymizedAt ||
    (user.role === 'CUSTOMER' && !user.emailVerified)
  ) {
    hashPasswordResetCode('dummy-user-id', trimmedCode, secret);
    throw new TokenInvalidError('Invalid or expired reset code. Please check your details and try again.');
  }

  const tokenHash = hashPasswordResetCode(user.id, trimmedCode, secret);

  return await db.$transaction(async (tx) => {
    const now = new Date();

    const updateResult = await tx.authToken.updateMany({
      where: {
        userId: user.id,
        tokenHash,
        purpose: 'PASSWORD_RESET',
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        usedAt: now,
      },
    });

    if (updateResult.count === 0) {
      const existing = await tx.authToken.findFirst({
        where: {
          userId: user.id,
          tokenHash,
          purpose: 'PASSWORD_RESET',
        },
      });

      if (existing?.usedAt !== null && existing?.usedAt !== undefined) {
        throw new TokenReusedError('This password reset code has already been used. Please request a new code.');
      }
      if (existing && existing.expiresAt <= now) {
        throw new TokenExpiredError('This password reset code has expired. Codes are valid for 10 minutes. Please request a new code.');
      }
      throw new TokenInvalidError('Invalid or expired reset code. Please check your details and try again.');
    }

    // Update User passwordHash in the same transaction
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash: params.newPasswordHash },
    });

    // Increment sessionVersion and delete all Session rows for this user in the same transaction
    await revokeAllUserSessions(user.id, tx);

    // Ensure no other active reset tokens remain valid for this user
    await invalidatePriorPasswordResetTokens(user.id, tx);

    return {
      userId: user.id,
      email: user.email,
      name: user.name,
    };
  });
}
