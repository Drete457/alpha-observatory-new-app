import { describe, expect, it } from 'vitest'
import {
  auditLogDetailSchema,
  auditLogFiltersSchema,
  paginationSchema,
} from '@/features/logs/schemas/logs.schema'
import { maskEmail, maskSensitiveData } from '@/features/logs/lib/mask'

describe('auditLogFiltersSchema (DoD: action/user/entity_type/date range)', () => {
  it('accepts an empty object and normalizes blanks to absent fields', () => {
    expect(auditLogFiltersSchema.parse({})).toEqual({})
    expect(auditLogFiltersSchema.parse({ action: '', user_id: ' ', entity_type: '' })).toEqual({})
  })

  it('accepts the enum actions and rejects unknown ones on the action path', () => {
    expect(auditLogFiltersSchema.parse({ action: 'export' }).action).toBe('export')
    const bad = auditLogFiltersSchema.safeParse({ action: 'transfer' })
    expect(bad.success).toBe(false)
    expect(bad.error!.issues[0]!.path).toEqual(['action'])
  })

  it('user_id must be a guid; entity_type trims and caps at 100', () => {
    const guid = '20000000-0000-4000-8000-000000000013'
    expect(auditLogFiltersSchema.parse({ user_id: guid }).user_id).toBe(guid)
    expect(auditLogFiltersSchema.safeParse({ user_id: 'not-a-guid' }).success).toBe(false)
    expect(auditLogFiltersSchema.parse({ entity_type: '  users  ' }).entity_type).toBe('users')
    expect(auditLogFiltersSchema.safeParse({ entity_type: 'x'.repeat(101) }).success).toBe(false)
  })

  it('<input type=date> shapes normalize to UTC ISO bounds (dateOnlyToIso)', () => {
    const parsed = auditLogFiltersSchema.parse({
      date_from: '2026-12-01',
      date_to: '2026-12-07T23:59:59.999Z',
    })
    expect(parsed.date_from).toBe('2026-12-01T00:00:00.000Z')
    expect(parsed.date_to).toBe('2026-12-07T23:59:59.999Z')
    expect(auditLogFiltersSchema.safeParse({ date_from: '01/12/2026' }).success).toBe(false)
  })
})

describe('auditLogDetailSchema + paginationSchema', () => {
  it('detail requires a guid id', () => {
    const guid = 'e2e00000-0000-4000-8000-0000000000a9'
    expect(auditLogDetailSchema.parse({ id: guid }).id).toBe(guid)
    expect(auditLogDetailSchema.safeParse({ id: '' }).success).toBe(false)
    expect(auditLogDetailSchema.safeParse({ id: 'zz' }).success).toBe(false)
  })

  it('limit coerces numerics inside 1..100; cursor blanks away, 129 chars rejected', () => {
    expect(paginationSchema.parse({ limit: '50' }).limit).toBe(50)
    expect(paginationSchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(paginationSchema.safeParse({ limit: 101 }).success).toBe(false)
    expect(paginationSchema.safeParse({ limit: 'abc' }).success).toBe(false)
    expect(paginationSchema.parse({ cursor: '' })).toEqual({})
    expect(paginationSchema.safeParse({ cursor: 'x'.repeat(129) }).success).toBe(false)
  })
})

describe('masking policy (DoD bullet 3 — sensitive payload values)', () => {
  it('keeps first char + domain for real addresses', () => {
    expect(maskEmail('filipe.mota@example.com')).toBe('f***@example.com')
    expect(maskEmail('a@b.co')).toBe('a***@b.co')
  })

  it('no-@ values collapse to ***; already-masked values are stable (idempotent)', () => {
    expect(maskEmail('nopii')).toBe('***')
    expect(maskEmail('f***@example.com')).toBe('f***@example.com')
    expect(maskEmail(maskEmail('someone@corp.io'))).toBe('s***@corp.io')
  })

  it('masks any string under a key containing "email" (case-insensitive), nested + arrays', () => {
    const masked = maskSensitiveData({
      email: 'top@secret.com',
      Email: 'caps@secret.com',
      recovery_email: 'rec@secret.com',
      full_name: 'Kept As Is',
      email_verified: true, // non-string under an email-ish key passes through
      nested: { contact: { email: 'deep@secret.com' }, note: 'ok' },
      list: [{ EMAIL: 'arr@secret.com' }, 'plain string'],
    }) as Record<string, unknown>

    expect(masked.email).toBe('t***@secret.com')
    expect(masked.Email).toBe('c***@secret.com')
    expect(masked.recovery_email).toBe('r***@secret.com')
    expect(masked.full_name).toBe('Kept As Is')
    expect(masked.email_verified).toBe(true)
    expect((masked.nested as { contact: { email: string } }).contact.email).toBe('d***@secret.com')
    expect((masked.nested as { note: string }).note).toBe('ok')
    const list = masked.list as Array<Record<string, unknown>>
    expect(list[0]!.EMAIL).toBe('a***@secret.com')
    expect(list[1]).toBe('plain string')
  })

  it('does NOT guess: email-shaped values under other keys stay intact (documented policy)', () => {
    const masked = maskSensitiveData({ username: 'someone@corp.io' }) as Record<string, unknown>
    expect(masked.username).toBe('someone@corp.io')
  })

  it('null/scalar roots pass through untouched', () => {
    expect(maskSensitiveData(null)).toBeNull()
    expect(maskSensitiveData('plain')).toBe('plain')
    expect(maskSensitiveData(undefined)).toBeUndefined()
    expect(maskSensitiveData(42)).toBe(42)
  })
})
