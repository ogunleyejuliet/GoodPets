import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';

export const SESSION_COOKIE_NAME = 'goodpets_session';
export const CUSTOMER_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const STAFF_SESSION_MAX_AGE_SECONDS = 8 * 60 * 60; // 8 hours
export const LAST_ACTIVE_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes

// Raw tokens are 32 CSPRNG bytes base64url-encoded (43 URL-safe chars)
const RAW_SESSION_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

// Pre-computed valid Argon2id hash for constant-time comparison when email is not found
// Prevents user enumeration via timing discrepancies (PRD FR-003, BR-045)
export const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$WJ1l8aV9qEHzLg1h1vY6sC3bQ4qX5zW6yA7bC8dE9f0';

type DbClient = typeof prisma | Prisma.TransactionClient;

export interface CreatedUserSession {
  rawToken: string;
  maxAgeSeconds: number;
  expiresAt: Date;
  session: {
    id: string;
    userId: string;
    sessionVersion: number;
    expiresAt: Date;
    lastActiveAt: Date;
    createdAt: Date;
  };
}

/**
 * Generates a random 4-digit customer ID between 1000 and 9999 (inclusive).
 * Uses cryptographically secure random integers.
 */
export function generateRandomCustomerId(): string {
  return crypto.randomInt(1000, 10000).toString();
}

/**
 * Resolves the fixed session lifetime in seconds for a user role.
 * CUSTOMER -> 30 days; FRONT_DESK / MANAGER (and any non-customer fallback) -> 8 hours.
 */
export function getSessionLifetimeSeconds(role: string): number {
  if (role === 'CUSTOMER') {
    return CUSTOMER_SESSION_MAX_AGE_SECONDS;
  }
  return STAFF_SESSION_MAX_AGE_SECONDS;
}

/**
 * Generates a cryptographically random 256-bit opaque session token.
 */
export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Validates that a candidate session cookie value is a non-empty, well-formed opaque token.
 */
export function isValidRawSessionToken(token: unknown): token is string {
  return typeof token === 'string' && RAW_SESSION_TOKEN_REGEX.test(token);
}

/**
 * Computes the SHA-256 hex digest stored in Session.tokenHash.
 */
export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function getSessionCookieOptions(
  maxAgeSeconds: number = CUSTOMER_SESSION_MAX_AGE_SECONDS
) {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

/**
 * Creates a database-backed Session with a CSPRNG opaque token, storing only its SHA-256 hash.
 * Database expiresAt and cookie maxAge share the exact same role-specific fixed lifetime.
 */
export async function createUserSession(
  user: { id: string; role: string; sessionVersion: number },
  db: DbClient = prisma
): Promise<CreatedUserSession> {
  const maxAgeSeconds = getSessionLifetimeSeconds(user.role);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + maxAgeSeconds * 1000);
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);

  const session = await db.session.create({
    data: {
      userId: user.id,
      tokenHash,
      sessionVersion: user.sessionVersion,
      expiresAt,
      lastActiveAt: now,
      createdAt: now,
    },
    select: {
      id: true,
      userId: true,
      sessionVersion: true,
      expiresAt: true,
      lastActiveAt: true,
      createdAt: true,
    },
  });

  return {
    rawToken,
    maxAgeSeconds,
    expiresAt,
    session,
  };
}

/**
 * Revokes a single session matching the raw cookie token (used for single-device sign-out).
 */
export async function revokeSessionByToken(
  rawToken: string,
  db: DbClient = prisma
): Promise<boolean> {
  if (!isValidRawSessionToken(rawToken)) {
    return false;
  }

  const tokenHash = hashSessionToken(rawToken);
  const result = await db.session.deleteMany({
    where: { tokenHash },
  });
  return result.count > 0;
}

/**
 * Globally revokes all active sessions for a user by incrementing User.sessionVersion
 * and deleting all Session records belonging to that user.
 */
export async function revokeAllUserSessions(
  userId: string,
  tx?: Prisma.TransactionClient
): Promise<void> {
  const executeRevocation = async (client: Prisma.TransactionClient) => {
    await client.user.update({
      where: { id: userId },
      data: {
        sessionVersion: { increment: 1 },
      },
    });
    await client.session.deleteMany({
      where: { userId },
    });
  };

  if (tx) {
    await executeRevocation(tx);
    return;
  }

  await prisma.$transaction(async (innerTx) => {
    await executeRevocation(innerTx);
  });
}

export interface AccountLockState {
  isActive?: boolean | null;
  deletionRequestedAt?: Date | string | null;
  anonymizedAt?: Date | string | null;
}

/**
 * Returns true if the account is inactive, pending deletion, or anonymized.
 */
export function isUserAccountLocked(user: AccountLockState | null | undefined): boolean {
  if (!user) return true;
  return (
    user.isActive === false ||
    user.deletionRequestedAt != null ||
    user.anonymizedAt != null
  );
}

/**
 * Server-side helper to verify the authenticated user from the database-backed session cookie.
 * Enforces expiry, sessionVersion, active/deletion/anonymization state, customer verification,
 * and allowedRoles, while throttling lastActiveAt updates to at most once every 5 minutes.
 */
export async function requireUser(allowedRoles?: string[]) {
  const cookieStore = cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!isValidRawSessionToken(rawToken)) {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          customerId: true,
          email: true,
          name: true,
          phone: true,
          role: true,
          isActive: true,
          deletionRequestedAt: true,
          anonymizedAt: true,
          sessionVersion: true,
          emailVerified: true,
          createdAt: true,
        },
      },
    },
  });

  if (!session || session.expiresAt <= now) {
    return null;
  }

  const user = session.user;
  if (!user || isUserAccountLocked(user)) {
    return null;
  }

  if (session.sessionVersion !== user.sessionVersion) {
    return null;
  }

  // Reject session if CUSTOMER has not verified their email (PRD 11.1, BR-047)
  if (user.role === 'CUSTOMER' && !user.emailVerified) {
    return null;
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return null;
  }

  // Conditional throttled lastActiveAt update (never extends fixed expiresAt)
  const throttleCutoff = new Date(now.getTime() - LAST_ACTIVE_THROTTLE_MS);
  if (session.lastActiveAt <= throttleCutoff) {
    await prisma.session
      .updateMany({
        where: {
          id: session.id,
          lastActiveAt: { lte: throttleCutoff },
        },
        data: { lastActiveAt: now },
      })
      .catch((err) => {
        console.warn(
          'Failed to update session lastActiveAt:',
          err instanceof Error ? err.message : 'Unknown error'
        );
      });
  }

  return {
    id: user.id,
    customerId: user.customerId,
    email: user.email,
    name: user.name,
    phone: user.phone,
    role: user.role,
    isActive: user.isActive,
    sessionVersion: user.sessionVersion,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
  };
}

/**
 * Verifies same-origin for cookie-authenticated state-changing route handlers (CSRF mitigation).
 * - Always rejects cross-site Sec-Fetch-Site headers.
 * - Whenever Origin or Referer is present, its host must match the request host.
 * - In production or browser-mode requests, requires Origin or Referer to be present.
 */
export function verifySameOrigin(request: {
  headers: { get(name: string): string | null };
  url?: string;
}): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  let urlHost = '';
  if (request.url) {
    try {
      urlHost = new URL(request.url).host.toLowerCase();
    } catch {
      urlHost = '';
    }
  }

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0].trim().toLowerCase();
  const hostHeader = request.headers.get('host')?.split(',')[0].trim().toLowerCase();
  const expectedHost = forwardedHost || hostHeader || urlHost;

  const origin = request.headers.get('origin')?.trim();
  if (origin) {
    if (!expectedHost || origin === 'null') return false;
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return originHost === expectedHost;
    } catch {
      return false;
    }
  }

  const referer = request.headers.get('referer')?.trim();
  if (referer) {
    if (!expectedHost) return false;
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      return refererHost === expectedHost;
    } catch {
      return false;
    }
  }

  const secFetchMode = request.headers.get('sec-fetch-mode')?.trim();
  if (process.env.NODE_ENV === 'production' || Boolean(secFetchMode)) {
    return false;
  }

  return true;
}
