import { describe, expect, it } from 'vitest'
import {
  createReceptionEntrySchema,
  paginationSchema,
  receptionDetailSchema,
  receptionFiltersSchema,
} from '@/features/reception/schemas/reception.schema'

const GUID = '6f1a2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b'

describe('createReceptionEntrySchema', () => {
  it('accepts a registered-user entry (user_id only)', () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02T14:30:00.000Z',
      user_id: GUID,
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.user_id).toBe(GUID)
      expect(parsed.data.visitor_name).toBeUndefined()
    }
  })

  it('accepts a visitor entry (visitor_name only, trimmed)', () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02T14:30:00.000Z',
      visitor_name: '  Maria Visitor  ',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.visitor_name).toBe('Maria Visitor')
  })

  it('rejects an entry with NEITHER user nor visitor — contract message + path verbatim (DoD)', () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02T14:30:00.000Z',
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      const first = parsed.error.issues[0]!
      expect(first.message).toBe('Either user or visitor name is required')
      expect(first.path).toEqual(['visitor_name'])
    }
  })

  it('empty strings normalize away BEFORE the refine (both blank → same contract error)', () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02T14:30:00.000Z',
      user_id: '',
      visitor_name: '   ',
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues[0]!.message).toBe('Either user or visitor name is required')
    }
  })

  it("date-only 'YYYY-MM-DD' normalizes to UTC midnight ISO (dateOnlyToIso convention)", () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02',
      visitor_name: 'A',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.entry_date).toBe('2026-07-02T00:00:00.000Z')
  })

  it("'YYYY-MM-DDTHH:mm' (datetime-local) gets seconds appended", () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02T14:30',
      visitor_name: 'A',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.entry_date).toBe('2026-07-02T14:30:00.000Z')
  })

  it('rejects a non-guid user_id and a garbage date with contract-shaped messages', () => {
    expect(
      createReceptionEntrySchema.safeParse({
        entry_date: '2026-07-02T14:30:00.000Z',
        user_id: 'not-a-uuid',
      }).success
    ).toBe(false)
    const badDate = createReceptionEntrySchema.safeParse({
      entry_date: 'yesterday',
      visitor_name: 'A',
    })
    expect(badDate.success).toBe(false)
    if (!badDate.success) expect(badDate.error.issues[0]!.message).toBe('Invalid date')
  })

  it("empty purpose/notes become NULL ('' textarea must not store empty strings)", () => {
    const parsed = createReceptionEntrySchema.safeParse({
      entry_date: '2026-07-02T14:30:00.000Z',
      visitor_name: 'A',
      purpose: '',
      notes: '',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.purpose).toBeNull()
      expect(parsed.data.notes).toBeNull()
    }
  })

  it('caps visitor_name at 255 and notes at 5000', () => {
    expect(
      createReceptionEntrySchema.safeParse({
        entry_date: '2026-07-02T14:30:00.000Z',
        visitor_name: 'x'.repeat(256),
      }).success
    ).toBe(false)
    expect(
      createReceptionEntrySchema.safeParse({
        entry_date: '2026-07-02T14:30:00.000Z',
        visitor_name: 'A',
        notes: 'y'.repeat(5001),
      }).success
    ).toBe(false)
  })
})

describe('receptionFiltersSchema', () => {
  it('maps empty strings to undefined (no poison on gte()/lte()/like())', () => {
    const parsed = receptionFiltersSchema.safeParse({
      date_from: '',
      date_to: '',
      user_id: '',
      search: '',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data).toEqual({})
  })

  it('normalizes date-only range endpoints to ISO', () => {
    const parsed = receptionFiltersSchema.safeParse({ date_from: '2026-01-01' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.date_from).toBe('2026-01-01T00:00:00.000Z')
  })

  it('trims a real search term', () => {
    const parsed = receptionFiltersSchema.safeParse({ search: '  Maria  ' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.search).toBe('Maria')
  })
})

describe('receptionDetailSchema / paginationSchema', () => {
  it('detail requires a guid id', () => {
    expect(receptionDetailSchema.safeParse({ id: GUID }).success).toBe(true)
    expect(receptionDetailSchema.safeParse({ id: 'x' }).success).toBe(false)
  })

  it('accepts the composite date-keyset cursor (epoch:id base64url, >64 chars)', () => {
    const cursor = Buffer.from(`1785758400000:${GUID}`, 'utf-8').toString('base64url')
    expect(cursor.length).toBeGreaterThan(64) // would exceed the shared users schema cap
    const parsed = paginationSchema.safeParse({ cursor, limit: '20' })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.cursor).toBe(cursor)
      expect(parsed.data.limit).toBe(20)
    }
  })

  it('treats empty cursor as absent; caps length at 128 and limit at 100', () => {
    expect(paginationSchema.safeParse({ cursor: '' }).data?.cursor).toBeUndefined()
    expect(paginationSchema.safeParse({ cursor: 'a'.repeat(129) }).success).toBe(false)
    expect(paginationSchema.safeParse({ limit: 101 }).success).toBe(false)
  })
})
