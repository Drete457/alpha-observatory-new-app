/**
 * Guards the invariants of src/server/security/csp.ts:
 *  - buildCsp() without a nonce (dev / static fallback) never leaks a 'nonce-' source
 *    into script-src, and dev carries the documented Turbopack HMR relaxations.
 *  - buildCsp(nonce) (production proxy path) puts EXACTLY ONE 'nonce-<n>' source in
 *    script-src — Next's extractor (get-script-nonce-from-header.js) takes the first
 *    valid nonce of script-src (fallback default-src), so the value must be parseable
 *    by that charset and must not duplicate.
 *  - createCspNonce() output matches the charset Next accepts.
 */
import { describe, expect, it } from 'vitest'
import { buildCsp, createCspNonce } from '@/server/security/csp'

function directive(policy: string, name: string): string {
  const match = policy
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `))
  if (!match) throw new Error(`missing directive ${name} in: ${policy}`)
  return match
}

describe('createCspNonce', () => {
  it('matches the base64 charset Next.js accepts in a nonce source', () => {
    // node_modules/next/dist/server/app-render/get-script-nonce-from-header.js
    for (let i = 0; i < 50; i++) {
      expect(createCspNonce()).toMatch(/^[A-Za-z0-9+/_-]+={0,2}$/)
    }
  })

  it('is unique per call', () => {
    const nonces = new Set(Array.from({ length: 20 }, () => createCspNonce()))
    expect(nonces.size).toBe(20)
  })
})

describe('buildCsp', () => {
  const isDev = process.env.NODE_ENV !== 'production'
  const scriptSrc = (nonce?: string) => directive(buildCsp(nonce), 'script-src')

  it('nonce-less policy never contains a nonce source', () => {
    expect(scriptSrc()).not.toContain("'nonce-")
  })

  it('nonce-less policy keeps the strict production baseline outside dev', () => {
    if (isDev) {
      // Dev relaxations are documented in csp.ts (Turbopack HMR).
      expect(scriptSrc()).toContain("'unsafe-inline'")
      expect(scriptSrc()).toContain("'unsafe-eval'")
      expect(directive(buildCsp(), 'connect-src')).toContain('ws:')
    } else {
      expect(scriptSrc()).toBe("script-src 'self' https://challenges.cloudflare.com")
    }
  })

  it('nonced policy contains exactly one parseable nonce source', () => {
    const nonce = createCspNonce()
    const sources = scriptSrc(nonce)
      .split(/\s+/)
      .slice(1)
      .filter((s) => s.startsWith("'nonce-"))
    expect(sources).toEqual([`'nonce-${nonce}'`])
    // Round-trips through Next's own extraction regex (script-src branch).
    expect(`'nonce-${nonce}'`).toMatch(/^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/)
    // 'self' + Turnstile origin remain as old-browser fallbacks alongside the nonce.
    expect(scriptSrc(nonce)).toContain("'self'")
    expect(scriptSrc(nonce)).toContain('https://challenges.cloudflare.com')
  })

  it('nonced policy adds strict-dynamic + report-sample (host allowlists ignored by modern browsers)', () => {
    const sources = scriptSrc(createCspNonce())
    expect(sources).toContain("'strict-dynamic'")
    expect(sources).toContain("'report-sample'")
    // The nonce-less (dev/static fallback) policy must NOT carry strict-dynamic —
    // without a nonce it would block every script.
    expect(scriptSrc()).not.toContain("'strict-dynamic'")
  })

  it('does NOT enforce Trusted Types yet (Next 16.4 router uses unguarded script.src sinks)', () => {
    // Regression guard for the trial rollback: enabling require-trusted-types-for
    // broke client-side navigations ("requires 'TrustedScriptURL' assignment").
    const policy = buildCsp(createCspNonce())
    expect(policy).not.toContain('require-trusted-types-for')
    expect(policy).not.toContain('trusted-types')
  })

  it('always keeps the decisions.md §CSP baseline directives', () => {
    const policy = buildCsp(createCspNonce())
    for (const d of [
      "default-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-src 'self' https://challenges.cloudflare.com",
    ]) {
      expect(policy).toContain(d)
    }
    expect(directive(policy, 'img-src')).toContain('https://*.googleusercontent.com')
    // blob: is required for the local avatar preview (URL.createObjectURL pre-upload).
    expect(directive(policy, 'img-src')).toContain('blob:')
  })
})
