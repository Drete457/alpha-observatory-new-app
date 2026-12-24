/**
 * The proxy matcher excludes only static assets/API/Next internals (paths with an
 * extension or under /_next); every HTML document route passes through it, so no
 * document renders without the policy.
 */
import { randomBytes } from 'node:crypto'

export function createCspNonce(): string {
  return randomBytes(16).toString('base64')
}

export function buildCsp(nonce?: string): string {
  const isDev = process.env.NODE_ENV !== 'production'
  // Modern browsers: the per-request nonce + 'strict-dynamic' authorize Next's own
  // loader and everything it loads; host allowlists ('self', the Turnstile origin)
  // are ignored there and only act as fallbacks for older browsers (security guide
  // §3.2 — domain allowlists alone are bypassable via JSONP/open redirects).
  // 'report-sample' keeps violation reports debuggable if reporting is ever wired up.
  const scriptSrc = [
    'script-src',
    "'self'",
    ...(isDev ? ["'unsafe-inline'", "'unsafe-eval'"] : []),
    ...(nonce ? [`'nonce-${nonce}'`, "'strict-dynamic'", "'report-sample'"] : []),
    'https://challenges.cloudflare.com',
  ].join(' ')

  return [
    "default-src 'self'",
    // blob: = local avatar preview (URL.createObjectURL before upload); the blob is
    // created by our own page, never by third-party content.
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    scriptSrc,
    "frame-src 'self' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    isDev ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Trusted Types NOTE: `require-trusted-types-for 'script'` was trialed and rolled
    // back — Next 16.4's client router still assigns plain strings to script.src on
    // some navigations (blocked: "requires 'TrustedScriptURL' assignment"), which
    // breaks client-side routing. Revisit when Next routes ALL its sinks through the
    // 'nextjs' policy. XSS defense meanwhile: nonce + 'strict-dynamic' CSP above, and
    // the app renders user content exclusively through React text nodes (no innerHTML
    // sinks exist in src/ — enforced by review + the security e2e suite).
  ].join('; ')
}
