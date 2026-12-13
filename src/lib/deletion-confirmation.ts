import crypto from 'node:crypto';

export const DELETION_CONFIRMATION_COOKIE_NAME = 'goodpets_deletion_confirmation';
export const DELETION_CONFIRMATION_TTL_SECONDS = 60 * 60; // 1 hour

const MIN_AUTH_SECRET_LENGTH = 32;
const SIGNING_DOMAIN = 'goodpets:deletion-confirmation:v1';
const MAX_COOKIE_VALUE_LENGTH = 1024;

export interface VerifiedDeletionConfirmation {
  scheduledPurgeAt: string;
  expiresAt: number;
}

function getSigningKey(): Buffer | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < MIN_AUTH_SECRET_LENGTH) {
    return null;
  }
  return crypto.createHmac('sha256', secret).update(SIGNING_DOMAIN).digest();
}

function computeSignature(payloadSegment: string, key: Buffer): string {
  return crypto
    .createHmac('sha256', key)
    .update(`${SIGNING_DOMAIN}.${payloadSegment}`)
    .digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a, 'utf8');
  const bBuffer = Buffer.from(b, 'utf8');
  if (aBuffer.length !== bBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuffer, bBuffer);
}

function parseIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) {
    return null;
  }
  return new Date(time).toISOString();
}

export function getDeletionConfirmationCookieOptions(
  maxAgeSeconds: number = DELETION_CONFIRMATION_TTL_SECONDS
) {
  return {
    name: DELETION_CONFIRMATION_COOKIE_NAME,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

/**
 * Builds a tamper-evident confirmation cookie value signed with an HMAC-SHA256 key
 * derived from the existing AUTH_SECRET. Returns null (fail closed) when the secret
 * is missing, the purge date is invalid, or the TTL is not positive.
 */
export function signDeletionConfirmation(input: {
  scheduledPurgeAt: unknown;
  now?: Date;
  ttlSeconds?: number;
}): string | null {
  const scheduledPurgeAt = parseIsoDate(input.scheduledPurgeAt);
  if (!scheduledPurgeAt) {
    return null;
  }

  const key = getSigningKey();
  if (!key) {
    return null;
  }

  const now = input.now ?? new Date();
  const ttlSeconds = input.ttlSeconds ?? DELETION_CONFIRMATION_TTL_SECONDS;
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    return null;
  }

  const payload = {
    v: 1,
    exp: now.getTime() + Math.trunc(ttlSeconds) * 1000,
    spa: scheduledPurgeAt,
  };
  const payloadSegment = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signatureSegment = computeSignature(payloadSegment, key);
  return `${payloadSegment}.${signatureSegment}`;
}

/**
 * Verifies a confirmation cookie value. Rejects missing, malformed, tampered and
 * expired values by returning null. Never throws on untrusted input.
 */
export function verifyDeletionConfirmation(
  rawValue: unknown,
  now: Date = new Date()
): VerifiedDeletionConfirmation | null {
  if (typeof rawValue !== 'string') {
    return null;
  }
  if (rawValue.length === 0 || rawValue.length > MAX_COOKIE_VALUE_LENGTH) {
    return null;
  }

  const key = getSigningKey();
  if (!key) {
    return null;
  }

  const parts = rawValue.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [payloadSegment, signatureSegment] = parts;
  if (
    !payloadSegment ||
    !signatureSegment ||
    !/^[A-Za-z0-9_-]+$/.test(payloadSegment) ||
    !/^[A-Za-z0-9_-]+$/.test(signatureSegment)
  ) {
    return null;
  }

  const expectedSignature = computeSignature(payloadSegment, key);
  if (!safeEqual(signatureSegment, expectedSignature)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const payload = parsed as Record<string, unknown>;
  if (payload.v !== 1) {
    return null;
  }
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return null;
  }
  if (payload.exp <= now.getTime()) {
    return null;
  }

  const scheduledPurgeAt = parseIsoDate(payload.spa);
  if (!scheduledPurgeAt) {
    return null;
  }

  return { scheduledPurgeAt, expiresAt: payload.exp };
}
