/**
 * External access tokens — crypto + policy helpers shared by the admin service and
 * the external read API route. SECURITY contract:
 * - plaintext = `aoat_` + 32 random bytes (base64url, ~43 chars) — shown ONCE;
 * - only SHA-256(plaintext) is persisted (unique-index lookup, constant-time compare
 *   is unnecessary because the hash itself is the lookup key, not a secret compare);
 * - lifetime hard-capped at MAX_TOKEN_TTL_DAYS; expired rows never authenticate;
 * - rows hard-deleted TOKEN_PURGE_GRACE_DAYS after expiry (lazy purge on admin list
 *   and on auth attempts — no cron needed for a single-instance deployment).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  MAX_TOKEN_TTL_DAYS,
  TOKEN_PURGE_GRACE_DAYS,
} from '@/features/administration/schemas/access-token.schema'

const TOKEN_PREFIX = 'aoat_'
/** Prefix shown in the admin table — enough to identify, useless to authenticate. */
export const DISPLAY_PREFIX_LENGTH = 12

export function generatePlaintextToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
}

export function hashToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex')
}

/** Shape gate before any DB lookup (cheap rejection of junk/giant Authorization values). */
export function isPlausibleToken(value: string): boolean {
  return value.length <= 128 && /^aoat_[A-Za-z0-9_-]{20,}$/.test(value)
}

/** Constant-time compare of the stored hash vs the presented token's hash. */
export function tokenHashMatches(storedHash: string, plaintext: string): boolean {
  const a = Buffer.from(storedHash, 'utf8')
  const b = Buffer.from(hashToken(plaintext), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** expires_at for a validated ttl (defence-in-depth clamp — schema already caps). */
export function expiryFromTtl(ttlDays: number, now = new Date()): Date {
  const days = Math.min(Math.max(Math.trunc(ttlDays), 1), MAX_TOKEN_TTL_DAYS)
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
}

/** Rows strictly older than expires_at + grace are purgeable. */
export function purgeCutoff(now = new Date()): Date {
  return new Date(now.getTime() - TOKEN_PURGE_GRACE_DAYS * 24 * 60 * 60 * 1000)
}
