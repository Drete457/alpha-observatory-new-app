import { describe, expect, it } from 'vitest'
import {
  DISPLAY_PREFIX_LENGTH,
  expiryFromTtl,
  generatePlaintextToken,
  hashToken,
  isPlausibleToken,
  purgeCutoff,
  tokenHashMatches,
} from '@/server/services/access-token.service'
import {
  deleteAccessTokenSchema,
  generateAccessTokenSchema,
  MAX_TOKEN_TTL_DAYS,
  TOKEN_PURGE_GRACE_DAYS,
} from '@/features/administration/schemas/access-token.schema'

describe('token crypto helpers', () => {
  it('generates unique aoat_-prefixed tokens with high entropy', () => {
    const a = generatePlaintextToken()
    const b = generatePlaintextToken()
    expect(a).toMatch(/^aoat_[A-Za-z0-9_-]{40,}$/)
    expect(a).not.toBe(b)
    expect(isPlausibleToken(a)).toBe(true)
  })

  it('hash is deterministic SHA-256 hex; plaintext never equals the hash', () => {
    const t = generatePlaintextToken()
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashToken(t)).toBe(hashToken(t))
    expect(hashToken(t)).not.toBe(t)
  })

  it('constant-time compare accepts the right token and rejects any other', () => {
    const t = generatePlaintextToken()
    const stored = hashToken(t)
    expect(tokenHashMatches(stored, t)).toBe(true)
    expect(tokenHashMatches(stored, generatePlaintextToken())).toBe(false)
    expect(tokenHashMatches('short', t)).toBe(false)
  })

  it('shape gate rejects junk before any DB lookup', () => {
    expect(isPlausibleToken('')).toBe(false)
    expect(isPlausibleToken('Bearer aoat_x')).toBe(false)
    expect(isPlausibleToken('aoat_short')).toBe(false)
    expect(isPlausibleToken(`aoat_${'a'.repeat(200)}`)).toBe(false)
    expect(isPlausibleToken(`wrong_${'a'.repeat(40)}`)).toBe(false)
  })

  it('display prefix identifies without authenticating', () => {
    const t = generatePlaintextToken()
    const prefix = t.slice(0, DISPLAY_PREFIX_LENGTH)
    expect(prefix.startsWith('aoat_')).toBe(true)
    expect(isPlausibleToken(prefix)).toBe(false)
  })

  it('expiry clamps to 1..7 days even if a caller bypasses the schema', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    expect(expiryFromTtl(7, now).toISOString()).toBe('2026-01-08T00:00:00.000Z')
    expect(expiryFromTtl(999, now).toISOString()).toBe('2026-01-08T00:00:00.000Z')
    expect(expiryFromTtl(0, now).toISOString()).toBe('2026-01-02T00:00:00.000Z')
    expect(expiryFromTtl(2.9, now).toISOString()).toBe('2026-01-03T00:00:00.000Z')
  })

  it('purge cutoff = now − grace days (rows older than expiry+grace get deleted)', () => {
    const now = new Date('2026-01-10T00:00:00Z')
    const cutoff = purgeCutoff(now)
    expect(cutoff.toISOString()).toBe(
      new Date(now.getTime() - TOKEN_PURGE_GRACE_DAYS * 86400_000).toISOString()
    )
    // expired 4 days ago → purgeable; expired 2 days ago → kept
    const expired4d = new Date('2026-01-06T00:00:00Z')
    const expired2d = new Date('2026-01-08T00:00:00Z')
    expect(expired4d < cutoff).toBe(true)
    expect(expired2d < cutoff).toBe(false)
  })
})

describe('generateAccessTokenSchema', () => {
  it('accepts name + ttl and normalizes blank description to null', () => {
    const r = generateAccessTokenSchema.safeParse({
      name: '  Owner AI  ',
      description: '   ',
      ttl_days: '7',
    })
    expect(r.success).toBe(true)
    if (!r.success) return
    expect(r.data.name).toBe('Owner AI')
    expect(r.data.description).toBeNull()
    expect(r.data.ttl_days).toBe(7)
  })

  it('rejects blank name, ttl > 7, ttl < 1 and non-integer ttl', () => {
    expect(generateAccessTokenSchema.safeParse({ name: '', ttl_days: 7 }).success).toBe(false)
    expect(
      generateAccessTokenSchema.safeParse({ name: 'x', ttl_days: MAX_TOKEN_TTL_DAYS + 1 }).success
    ).toBe(false)
    expect(generateAccessTokenSchema.safeParse({ name: 'x', ttl_days: 0 }).success).toBe(false)
    expect(generateAccessTokenSchema.safeParse({ name: 'x', ttl_days: 1.5 }).success).toBe(false)
  })

  it('never accepts a client-supplied token value (unknown keys are stripped)', () => {
    const r = generateAccessTokenSchema.safeParse({
      name: 'x',
      ttl_days: 1,
      token: 'aoat_forged',
      token_hash: 'deadbeef',
    })
    expect(r.success).toBe(true)
    if (!r.success) return
    expect('token' in r.data).toBe(false)
    expect('token_hash' in r.data).toBe(false)
  })
})

describe('deleteAccessTokenSchema', () => {
  it('requires a GUID id', () => {
    expect(deleteAccessTokenSchema.safeParse({ id: 'not-a-guid' }).success).toBe(false)
    expect(
      deleteAccessTokenSchema.safeParse({ id: '123e4567-e89b-42d3-a456-426614174000' }).success
    ).toBe(true)
  })
})
