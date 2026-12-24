/**
 * Fixed-window rate limiter (per process).
 *
 * LIMITATION (accepted limitation): state is an in-memory Map — a process
 * restart clears all buckets and multiple instances would multiply quotas. This app
 * is a SINGLE-instance deployment (documented in docs/production-setup.md); if it
 * ever scales out, move this state to shared storage keeping the same interface.
 * The limiter is defense-in-depth: Turnstile + honeypot are the primary public
 * anti-bot controls, RBAC + Zod are the primary write controls.
 */
interface RateRecord {
  count: number
  resetAt: number
}

class RateLimitService {
  private limits = new Map<string, RateRecord>()
  private sweeper: ReturnType<typeof setInterval> | undefined

  constructor() {
    // Keep at most one timer per process; unref so it never holds the event loop open
    // (vitest/tsx scripts exit cleanly).
    if (!this.sweeper) {
      this.sweeper = setInterval(() => this.sweep(Date.now()), 60_000)
      this.sweeper.unref?.()
    }
  }

  async checkLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean> {
    const now = Date.now()
    const record = this.limits.get(key)

    if (!record || now > record.resetAt) {
      this.limits.set(key, { count: 1, resetAt: now + windowMs })
      return true
    }

    if (record.count >= maxRequests) {
      return false
    }

    record.count++
    return true
  }

  /** Remaining requests in the current window (for Retry-After style messaging). */
  async remaining(key: string, maxRequests: number): Promise<number> {
    const now = Date.now()
    const record = this.limits.get(key)
    if (!record || now > record.resetAt) return maxRequests
    return Math.max(0, maxRequests - record.count)
  }

  /** Test/ops escape hatch — clear state (used by unit tests). */
  reset(): void {
    this.limits.clear()
  }

  private sweep(now: number): void {
    for (const [key, record] of this.limits) {
      if (now > record.resetAt) this.limits.delete(key)
    }
  }
}

export const rateLimitService = new RateLimitService()

export const SERVER_ACTION_RATE_LIMIT = {
  max: 100,
  windowMs: 60 * 1000,
} as const

const ENV_MAX = Number(process.env.REGISTRATION_RATE_LIMIT_MAX ?? '')
export const REGISTRATION_RATE_LIMIT = {
  max: Number.isFinite(ENV_MAX) && ENV_MAX > 0 ? ENV_MAX : 5,
  windowMs: 60 * 60 * 1000,
} as const

/**
 * Fallback for public registration when NO trustworthy client IP exists (direct
 * connection, TRUSTED_PROXY_HOPS=0 — see clientIpFromHeaders). Requests are bucketed
 * by the anonymous `reg_bucket` cookie; clients WITHOUT the cookie share this looser
 * bucket with a SHORT window so a handful of junk requests can never lock legitimate
 * direct registrants out for an hour (the old global 5/h `unknown` bucket could).
 */
export const REGISTRATION_NO_IP_RATE_LIMIT = {
  max: 30,
  windowMs: 10 * 60 * 1000,
} as const

/**
 * Per-visitor registration bucket key. The cookie value is CLIENT-CONTROLLED — this
 * is NOT an authorization input, only a rate-limit partition that removes the global
 * choke point. A forged rotating cookie weakens the limit the same way a forged XFF
 * did with a forgeable XFF; behind a trusted proxy the unforgeable IP key takes precedence.
 */
export function registrationBucketKey(ip: string | null, regBucketCookie: string | null): string {
  if (ip) return `registration:${ip}`
  if (regBucketCookie && /^[0-9a-f-]{36}$/i.test(regBucketCookie)) {
    return `registration:cookie:${regBucketCookie.toLowerCase()}`
  }
  return 'registration:no-ip'
}

/** Extract the anonymous reg_bucket cookie (UUID) from a raw Cookie header. */
export function regBucketFromCookieHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null
  return /(?:^|;\s*)reg_bucket=([0-9a-fA-F-]{36})(?:;|$)/.exec(cookieHeader)?.[1] ?? null
}

/**
 * Public collaborator picker (anonymous "contacted by" search on /registration).
 * Read-only, names-only; enough for typing + scrolling a form submission.
 *
 * ACCEPTED RISK (product decision): an anonymous cursor-walk can still enumerate
 * the ACTIVE roster over time (names + UUIDs are public by design of this picker;
 * ≤ 30 requests × 50 rows per minute per visitor bucket). The limit slows bulk
 * scraping — it does not prevent it. Emails and every other column never leave
 * the server; the submit pipeline re-validates the picked id.
 */
export const COLLABORATOR_SEARCH_RATE_LIMIT = {
  max: 30,
  windowMs: 60 * 1000,
} as const

/** Same bucket partitioning as registrationBucketKey, separate namespace. */
export function collaboratorSearchBucketKey(
  ip: string | null,
  regBucketCookie: string | null
): string {
  if (ip) return `collab-search:${ip}`
  if (regBucketCookie && /^[0-9a-f-]{36}$/i.test(regBucketCookie)) {
    return `collab-search:cookie:${regBucketCookie.toLowerCase()}`
  }
  return 'collab-search:no-ip'
}
