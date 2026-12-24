import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyTurnstile } from '@/server/services/anti-bot.service'

/**
 * verifyTurnstile contract (public registration anti-bot gate).
 * Real keys live in .env — these tests NEVER hit the network (fetch is stubbed)
 * and pin their own env values around each case.
 */
describe('verifyTurnstile', () => {
  const REAL_LOOKING = '0x4TESTTESTTESTTESTTESTTESTTEST'
  let originalSecret: string | undefined
  let originalNodeEnv: string | undefined
  let originalBypass: string | undefined

  beforeEach(() => {
    originalSecret = process.env.TURNSTILE_SECRET_KEY
    originalNodeEnv = process.env.NODE_ENV
    originalBypass = process.env.ANTIBOT_DEV_BYPASS
    delete process.env.ANTIBOT_DEV_BYPASS // fail-closed default under test
  })

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY
    else process.env.TURNSTILE_SECRET_KEY = originalSecret
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    if (originalNodeEnv !== undefined) vi.stubEnv('NODE_ENV', originalNodeEnv)
    if (originalBypass === undefined) delete process.env.ANTIBOT_DEV_BYPASS
    else process.env.ANTIBOT_DEV_BYPASS = originalBypass
  })

  it('missing/placeholder secret: FAIL CLOSED in every environment without the explicit bypass', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'replace-with-turnstile-secret'
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    vi.stubEnv('NODE_ENV', 'development')
    expect(await verifyTurnstile('tok', null)).toBe(false)

    vi.stubEnv('NODE_ENV', 'production')
    expect(await verifyTurnstile('tok', null)).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('ANTIBOT_DEV_BYPASS=1 skips ONLY outside production (explicit dev opt-in)', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'replace-with-turnstile-secret'
    process.env.ANTIBOT_DEV_BYPASS = '1'
    vi.stubGlobal('fetch', vi.fn())

    vi.stubEnv('NODE_ENV', 'development')
    expect(await verifyTurnstile('tok', null)).toBe(true)

    vi.stubEnv('NODE_ENV', 'production')
    expect(await verifyTurnstile('tok', null)).toBe(false) // never bypasses production
  })

  it('real secret: POSTs siteverify and accepts ONLY success === true', async () => {
    process.env.TURNSTILE_SECRET_KEY = REAL_LOOKING
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true })))
    vi.stubGlobal('fetch', fetchSpy)

    expect(await verifyTurnstile('human-token', '203.0.113.7')).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
    const body = JSON.parse(String(init.body)) as Record<string, string>
    expect(body.secret).toBe(REAL_LOOKING)
    expect(body.response).toBe('human-token')
    expect(body.remoteip).toBe('203.0.113.7')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('success:false (bot/replayed token) → false, in every environment', async () => {
    process.env.TURNSTILE_SECRET_KEY = REAL_LOOKING
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ success: false })))
    )
    vi.stubEnv('NODE_ENV', 'development')
    expect(await verifyTurnstile('replayed', null)).toBe(false)
  })

  it('siteverify HTTP error → false even in dev (fail closed on bad upstream)', async () => {
    process.env.TURNSTILE_SECRET_KEY = REAL_LOOKING
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('oops', { status: 500 }))
    )
    vi.stubEnv('NODE_ENV', 'development')
    expect(await verifyTurnstile('tok', null)).toBe(false)
  })

  it('network failure reaching Cloudflare: fail closed everywhere; dev bypass is explicit', async () => {
    process.env.TURNSTILE_SECRET_KEY = REAL_LOOKING
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED')
      })
    )
    vi.stubEnv('NODE_ENV', 'production')
    expect(await verifyTurnstile('tok', null)).toBe(false)
    vi.stubEnv('NODE_ENV', 'development')
    expect(await verifyTurnstile('tok', null)).toBe(false)
    process.env.ANTIBOT_DEV_BYPASS = '1'
    expect(await verifyTurnstile('tok', null)).toBe(true)
  })
})
