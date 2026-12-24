/**
 * Imports the NextAuth handlers and exercises the two sessionless endpoints directly:
 *  - GET /api/auth/providers → 200 + google provider registered
 *  - GET /api/auth/csrf      → 200 + CSRF token + authjs.csrf-token cookie set
 * These prove the config module compiles, initializes Auth.js, and mounts under the
 * /api/auth/* tier-1 path without requiring a real OAuth roundtrip. Skips gracefully
 * when AUTH_SECRET cannot be resolved from the local .env.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'

function loadLocalEnv(): Record<string, string> {
  const root = process.cwd()
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (existsSync(fullPath)) return dotenv.parse(readFileSync(fullPath))
  }
  return {}
}

const localEnv = loadLocalEnv()
const hasSecret = Boolean(process.env.AUTH_SECRET ?? localEnv.AUTH_SECRET)

describe.skipIf(!hasSecret)('auth route handlers (config wiring)', () => {
  beforeAll(() => {
    process.env.AUTH_SECRET ??= localEnv.AUTH_SECRET
    process.env.AUTH_GOOGLE_ID ??= 'test-google-client-id'
    process.env.AUTH_GOOGLE_SECRET ??= 'test-google-client-secret'
    // DATABASE_URL must exist for the client import chain (pool creation is lazy).
    process.env.DATABASE_URL ??=
      localEnv.DATABASE_URL ?? 'mysql://app_user:x@127.0.0.1:3306/app_database'
  })

  it('GET /api/auth/providers lists google', async () => {
    const { handlers } = await import('@/server/auth/config')
    const req = new Request('http://localhost:3000/api/auth/providers', {
      headers: { origin: 'http://localhost:3000' },
    })
    const res = await handlers.GET(req as never)
    expect(res.status).toBe(200)
    const json = (await res.json()) as Record<string, { id: string }>
    expect(json.google?.id).toBe('google')
  })

  it('GET /api/auth/csrf returns a token and sets the csrf cookie', async () => {
    const { handlers } = await import('@/server/auth/config')
    const req = new Request('http://localhost:3000/api/auth/csrf', {
      headers: { origin: 'http://localhost:3000' },
    })
    const res = await handlers.GET(req as never)
    expect(res.status).toBe(200)
    const json = (await res.json()) as { csrfToken: string }
    expect(json.csrfToken).toMatch(/^[0-9a-f]{16,}$/)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toMatch(/authjs\.csrf-token=/)
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/SameSite=lax/i)
  })
})
