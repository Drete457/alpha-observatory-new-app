import { afterEach, describe, expect, it } from 'vitest'
import {
  clientIpFromHeaders,
  displayNameFromProfile,
  extractRequestContext,
  isProfileEmailVerified,
  normalizeEmail,
} from '@/server/auth/utils'

describe('normalizeEmail (§3.6 pt.1)', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Foo@Bar.TEST  ')).toBe('foo@bar.test')
  })
  it('returns null for missing or blank values', () => {
    expect(normalizeEmail(undefined)).toBeNull()
    expect(normalizeEmail(null)).toBeNull()
    expect(normalizeEmail('   ')).toBeNull()
    expect(normalizeEmail('')).toBeNull()
  })
})

describe('displayNameFromProfile (§3.6 pt.2)', () => {
  it('prefers the trimmed Google name', () => {
    expect(displayNameFromProfile('  Jane Doe ', 'jane@x.test')).toBe('Jane Doe')
  })
  it('falls back to the email local-part when name is missing/blank', () => {
    expect(displayNameFromProfile(null, 'jane@x.test')).toBe('jane')
    expect(displayNameFromProfile('   ', 'jane@x.test')).toBe('jane')
  })
  it('never returns blank and caps at 255 (schema NOT NULL / varchar length)', () => {
    expect(displayNameFromProfile('x'.repeat(300), 'a@b.test')).toHaveLength(255)
    // Empty email local-part must still produce a non-blank fallback.
    expect(displayNameFromProfile(null, '@x.test')).toBe('unknown')
    // A non-blank (even odd) Google name is preserved — it is user-controlled display data.
    expect(displayNameFromProfile('@', 'weird@x.test')).toBe('@')
  })
})

describe('isProfileEmailVerified (§3.6 pt.1 hardening — fail closed)', () => {
  it('accepts only the boolean true', () => {
    expect(isProfileEmailVerified(true)).toBe(true)
    expect(isProfileEmailVerified(false)).toBe(false)
    expect(isProfileEmailVerified(undefined)).toBe(false)
    expect(isProfileEmailVerified('true')).toBe(false)
    expect(isProfileEmailVerified(1)).toBe(false)
  })
})

describe('extractRequestContext (§3.8 actor metadata; trusted-proxy IP contract)', () => {
  afterEach(() => {
    delete process.env.TRUSTED_PROXY_HOPS
  })

  it('hops=0/unset: XFF is IGNORED entirely (client-forgeable on direct connections)', () => {
    const h = new Headers({
      'x-forwarded-for': ' 6.6.6.6, 203.0.113.7 ',
      'user-agent': 'UA/1.0',
    })
    expect(extractRequestContext(h)).toEqual({ ip: null, userAgent: 'UA/1.0' })
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '203.0.113.7' }))).toBeNull()
  })
  it('hops=0/unset: X-Real-IP is IGNORED too', () => {
    expect(extractRequestContext(new Headers({ 'x-real-ip': '198.51.100.9' })).ip).toBeNull()
  })
  it('hops=1: selects the hop appended by OUR proxy (last entry is the proxy-added peer)', () => {
    process.env.TRUSTED_PROXY_HOPS = '1'
    // our proxy appended the real peer (rightmost); everything left is client-supplied.
    const h = new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' })
    expect(clientIpFromHeaders(h)).toBe('203.0.113.7')
  })
  it('hops=2 (edge + our proxy): second-from-right is the client', () => {
    process.env.TRUSTED_PROXY_HOPS = '2'
    // edge appended 10.0.0.1 (rightmost); our proxy appended the real client before it.
    const h = new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7, 10.0.0.1' })
    expect(clientIpFromHeaders(h)).toBe('203.0.113.7')
  })
  it('hops>=1: falls back to x-real-ip (proxy-set) then null', () => {
    process.env.TRUSTED_PROXY_HOPS = '1'
    expect(extractRequestContext(new Headers({ 'x-real-ip': '198.51.100.9' })).ip).toBe(
      '198.51.100.9'
    )
    expect(extractRequestContext(new Headers()).ip).toBeNull()
    expect(extractRequestContext(new Headers()).userAgent).toBeNull()
  })
  it('caps ip to the schema width (45)', () => {
    process.env.TRUSTED_PROXY_HOPS = '1'
    const long = 'f'.repeat(60)
    expect(extractRequestContext(new Headers({ 'x-real-ip': long })).ip).toHaveLength(45)
  })
})
