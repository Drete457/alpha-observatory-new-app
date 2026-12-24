import { describe, expect, it } from 'vitest'
import {
  approveRegistrationSchema,
  pendingFiltersSchema,
  rejectRegistrationSchema,
} from '@/features/approvals/schemas/approval.schema'

const UUID = '9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

describe('approveRegistrationSchema', () => {
  it('accepts a guid id alone (review_notes optional)', () => {
    const parsed = approveRegistrationSchema.safeParse({ id: UUID })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.id).toBe(UUID)
      expect(parsed.data.review_notes).toBeUndefined()
    }
  })

  it('accepts trimmed notes up to 1000 chars', () => {
    const parsed = approveRegistrationSchema.safeParse({
      id: UUID,
      review_notes: `  ${'n'.repeat(999)}  `,
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.review_notes).toHaveLength(999)
  })

  it('normalizes empty-string notes to undefined (untouched optional textarea)', () => {
    const parsed = approveRegistrationSchema.safeParse({ id: UUID, review_notes: '' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.review_notes).toBeUndefined()
  })

  it('normalizes whitespace-only notes to absent; rejects oversized notes', () => {
    // optional field: spaces mean "no notes" (emptyToUndefined), never a baffling error.
    const blank = approveRegistrationSchema.safeParse({ id: UUID, review_notes: '   ' })
    expect(blank.success).toBe(true)
    if (blank.success) expect(blank.data.review_notes).toBeUndefined()

    expect(
      approveRegistrationSchema.safeParse({ id: UUID, review_notes: 'x'.repeat(1001) }).success
    ).toBe(false)
  })

  it('rejects a non-guid id with the contract message', () => {
    const parsed = approveRegistrationSchema.safeParse({ id: 'not-a-uuid' })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['id'])
      expect(parsed.error.issues[0]?.message).toBe('Invalid registration id')
    }
  })
})

describe('rejectRegistrationSchema', () => {
  it('requires non-empty review_notes (DoD: rejection requires a reason)', () => {
    const missing = rejectRegistrationSchema.safeParse({ id: UUID })
    expect(missing.success).toBe(false)
    if (!missing.success) expect(missing.error.issues[0]?.path).toEqual(['review_notes'])

    const blank = rejectRegistrationSchema.safeParse({ id: UUID, review_notes: '   ' })
    expect(blank.success).toBe(false)
    if (!blank.success) {
      expect(blank.error.issues[0]?.message).toBe('Rejection reason is required')
    }
  })

  it('accepts a trimmed reason up to 1000 chars', () => {
    const parsed = rejectRegistrationSchema.safeParse({
      id: UUID,
      review_notes: ` ${'r'.repeat(1000)} `,
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.review_notes).toHaveLength(1000)
  })
})

describe('pendingFiltersSchema', () => {
  it('maps empty search to undefined (no filter)', () => {
    const parsed = pendingFiltersSchema.safeParse({ search: '  ' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.search).toBeUndefined()
  })

  it('trims a real search term', () => {
    const parsed = pendingFiltersSchema.safeParse({ search: '  maria  ' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.search).toBe('maria')
  })

  it('rejects oversized search (same bound as UserFilters)', () => {
    expect(pendingFiltersSchema.safeParse({ search: 'x'.repeat(201) }).success).toBe(false)
  })

  it('ignores unknown keys (status is NOT a queue filter — pending-only by construction)', () => {
    const parsed = pendingFiltersSchema.safeParse({ status: 'approved' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data).not.toHaveProperty('status')
  })
})
