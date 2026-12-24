import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REGISTRATION_RATE_LIMIT,
  REGISTRATION_NO_IP_RATE_LIMIT,
  rateLimitService,
  registrationBucketKey,
} from '@/server/services/rate-limit.service'

describe('rateLimitService (in-memory sliding reset windows)', () => {
  beforeEach(() => {
    rateLimitService.reset()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('allows up to maxRequests inside the window, then blocks', async () => {
    for (let i = 0; i < 5; i++) {
      await expect(rateLimitService.checkLimit('ip:1', 5, 3_600_000)).resolves.toBe(true)
    }
    await expect(rateLimitService.checkLimit('ip:1', 5, 3_600_000)).resolves.toBe(false)
  })

  it('keys are independent (per IP/user)', async () => {
    for (let i = 0; i < 5; i++) await rateLimitService.checkLimit('ip:a', 5, 3_600_000)
    await expect(rateLimitService.checkLimit('ip:b', 5, 3_600_000)).resolves.toBe(true)
  })

  it('window resets after windowMs elapses', async () => {
    for (let i = 0; i < 5; i++) await rateLimitService.checkLimit('ip:1', 5, 3_600_000)
    await expect(rateLimitService.checkLimit('ip:1', 5, 3_600_000)).resolves.toBe(false)
    vi.advanceTimersByTime(3_600_001)
    await expect(rateLimitService.checkLimit('ip:1', 5, 3_600_000)).resolves.toBe(true)
  })

  it('remaining() reports the unused budget', async () => {
    await rateLimitService.checkLimit('ip:1', 5, 3_600_000)
    await expect(rateLimitService.remaining('ip:1', 5)).resolves.toBe(4)
  })

  it('sweeps expired entries on the periodic timer (bounded memory)', async () => {
    await rateLimitService.checkLimit('ip:1', 5, 1_000)
    vi.advanceTimersByTime(60_001) // sweeper tick
    // The map is private; observable via remaining() → fresh window reports the max.
    await expect(rateLimitService.remaining('ip:1', 5)).resolves.toBe(5)
  })

  it('registration limit defaults to the binding 5/hour outside tests env', () => {
    expect(REGISTRATION_RATE_LIMIT.max).toBe(
      process.env.REGISTRATION_RATE_LIMIT_MAX ? Number(process.env.REGISTRATION_RATE_LIMIT_MAX) : 5
    )
    expect(REGISTRATION_RATE_LIMIT.windowMs).toBe(3_600_000)
  })
})

describe('registrationBucketKey (no global choke point)', () => {
  const UUID_A = '11111111-1111-4111-8111-111111111111'
  const UUID_B = '22222222-2222-4222-8222-222222222222'

  it('trusted IP wins over any cookie', () => {
    expect(registrationBucketKey('203.0.113.7', UUID_A)).toBe('registration:203.0.113.7')
  })
  it('no IP: distinct cookies → distinct buckets', () => {
    const a = registrationBucketKey(null, UUID_A)
    const b = registrationBucketKey(null, UUID_B)
    expect(a).not.toBe(b)
    expect(a).toBe(`registration:cookie:${UUID_A}`)
  })
  it('no IP, no/invalid cookie → the shared no-ip fallback (never the old 5/h unknown)', () => {
    expect(registrationBucketKey(null, null)).toBe('registration:no-ip')
    expect(registrationBucketKey(null, 'junk')).toBe('registration:no-ip')
    expect(registrationBucketKey(null, '../../etc')).toBe('registration:no-ip')
  })
  it('fallback tier is looser with a SHORT window (30 per 10 min)', () => {
    expect(REGISTRATION_NO_IP_RATE_LIMIT.max).toBe(30)
    expect(REGISTRATION_NO_IP_RATE_LIMIT.windowMs).toBe(600_000)
  })
})
