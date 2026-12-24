import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'
import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'

/**
 * Dev-only cross-origin allowlist. The dev server already accepts `localhost`
 * and the hostname it was started with; extra entries are needed for LAN
 * hostnames such as `<ip>.nip.io`. Derived from the machine's current non-internal
 * IPv4 addresses so it survives DHCP changes — never hardcoded. Extra hosts
 * (tunnels, custom DNS) can be added via DEV_ALLOWED_ORIGINS (comma-separated).
 */
function devAllowedOrigins(): string[] {
  const lanIps = Object.values(networkInterfaces())
    .flat()
    .filter((iface) => iface && iface.family === 'IPv4' && !iface.internal)
    .map((iface) => iface!.address)
  const extra = (process.env.DEV_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return [...lanIps, ...lanIps.map((ip) => `${ip}.nip.io`), ...extra]
}

// App version for the admin health card — read once at config load (server-only).
const appVersion = (
  JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
    version: string
  }
).version

const nextConfig: NextConfig = {
  /* config options here */
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  // Fingerprinting hygiene: don't advertise the framework.
  poweredByHeader: false,
  // Dev-only: derived from the machine's current LAN IPs (see devAllowedOrigins).
  // Ignored by production builds.
  allowedDevOrigins: devAllowedOrigins(),
  env: { NEXT_PUBLIC_APP_VERSION: appVersion },
  cacheComponents: true,
  // partialPrefetching DISABLED: the experimental PPR/prefetch
  // interplay with server-action POSTs on prerendered pages coincided with a whole-
  // server wedge during pentest probing. Marginal perf gain, unacceptable DoS risk
  // on a single-instance deployment. Re-enable only after a controlled repro passes.
  partialPrefetching: false,
  experimental: {
    serverActions: {
      bodySizeLimit: '4mb',
    },
  },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // HSTS: browsers ignore it over plain HTTP, apply it
          // on HTTPS (tunnel/domain). No preload — that would be an irreversible
          // commitment for every subdomain.
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          // XS-leaks defense; 'same-origin-allow-popups' keeps any popup-based OAuth
          // flow working (security guide §3.4 — never jump straight to same-origin).
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          // Authenticated HTML/JSON must never be readable cross-origin (§3.5).
          { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
        ],
      },
      {
        // Next's static chunks are fetched by the Turnstile iframe challenge in some
        // modes; keep them embeddable while documents stay same-origin-only.
        source: '/_next/static/:path*',
        headers: [{ key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' }],
      },
    ]
  },
}

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

export default withNextIntl(nextConfig)
