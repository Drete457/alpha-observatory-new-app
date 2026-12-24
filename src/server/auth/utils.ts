export function normalizeEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase()
  return trimmed && trimmed.length > 0 ? trimmed : null
}

export function displayNameFromProfile(name: string | null | undefined, email: string): string {
  const trimmed = name?.trim()
  if (trimmed && trimmed.length > 0) {
    return trimmed.slice(0, 255)
  }
  const localPart = email.split('@')[0] ?? 'unknown'
  return (localPart.trim() || 'unknown').slice(0, 255)
}

export function isProfileEmailVerified(emailVerified: unknown): boolean {
  return emailVerified === true
}

/**
 * Client IP for audit rows + public rate-limit buckets.
 *
 * SECURITY: X-Forwarded-For / X-Real-IP are CLIENT-CONTROLLED
 * headers. They are only trustworthy when proxies WE control append/overwrite them.
 * Contract:
 *  - TRUSTED_PROXY_HOPS = 0 or unset (direct connection, e.g. `start:lan`): BOTH
 *    headers are IGNORED and this returns null. Next middleware/route handlers cannot
 *    see the socket peer address, so honest "unknown" beats forgeable "known":
 *    accepting a client-supplied XFF let attackers rotate fake IPs to bypass the
 *    registration rate limit and poison audit attribution. Consumers already handle
 *    ip: null (registration falls back to a per-cookie bucket, see registrationBucketKey).
 *  - TRUSTED_PROXY_HOPS = N >= 1: exactly N proxies we control append to XFF; the
 *    unforgeable client entry sits at hops[length - 1 - N]. Set this ONLY when the
 *    deployment really fronts the app with that many trusted proxies (caddy/nginx/
 *    cloudflared) — and those proxies must append (or overwrite) XFF.
 */
export function clientIpFromHeaders(headers: Headers): string | null {
  const rawHops = Number(process.env.TRUSTED_PROXY_HOPS ?? '')
  const trustedHops = Number.isInteger(rawHops) && rawHops > 0 ? rawHops : 0
  if (trustedHops === 0) return null // no trusted proxy → all IP headers are forgeable

  const xff = headers.get('x-forwarded-for')
  if (xff) {
    const hops = xff
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h.length > 0)
    if (hops.length > 0) {
      // The RIGHTMOST entry is the peer appended by the closest controlled proxy —
      // always unforgeable. TRUSTED_PROXY_HOPS counts ADDITIONAL trusted hops in
      // front of it (e.g. our nginx behind a CDN edge → 1 extra hop).
      const index = Math.max(0, hops.length - 1 - (trustedHops - 1))
      return hops[index]!.slice(0, 45)
    }
  }
  const realIp = headers.get('x-real-ip')
  return realIp ? realIp.trim().slice(0, 45) || null : null
}

export function extractRequestContext(headers: Headers): {
  ip: string | null
  userAgent: string | null
} {
  const userAgent = headers.get('user-agent')
  return {
    ip: clientIpFromHeaders(headers),
    userAgent: userAgent ? userAgent.slice(0, 2000) : null,
  }
}
