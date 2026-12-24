import { describe, expect, it } from 'vitest'
import {
  activityFiltersSchema,
  addParticipantSchema,
  createActivitySchema,
  removeParticipantSchema,
  updateActivitySchema,
} from '@/features/activities/schemas/activity.schema'
import {
  createActivityTypeSchema,
  updateActivityTypeSchema,
} from '@/features/activities/schemas/activity-type.schema'

const UUID = '9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const ISO = '2026-05-04T10:00:00.000Z'

describe('createActivitySchema', () => {
  it('accepts the contract shape', () => {
    const parsed = createActivitySchema.safeParse({
      activity_type_id: UUID,
      activity_date: ISO,
      title: 'Alpha Cafe',
      notes: 'evening',
    })
    expect(parsed.success).toBe(true)
  })

  it('accepts YYYY-MM-DD (date input) normalized to ISO midnight', () => {
    const parsed = createActivitySchema.safeParse({
      activity_type_id: UUID,
      activity_date: '2026-05-04',
      title: 'x',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.activity_date).toBe('2026-05-04T00:00:00.000Z')
  })

  it('rejects a missing/blank title with the contract message', () => {
    const parsed = createActivitySchema.safeParse({
      activity_type_id: UUID,
      activity_date: ISO,
      title: '   ',
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['title'])
      expect(parsed.error.issues[0]?.message).toBe('Title is required')
    }
  })

  it('rejects a non-guid activity_type_id and an invalid date', () => {
    expect(
      createActivitySchema.safeParse({ activity_type_id: 'nope', activity_date: ISO, title: 'a' })
        .success
    ).toBe(false)
    expect(
      createActivitySchema.safeParse({
        activity_type_id: UUID,
        activity_date: '04/05/2026',
        title: 'a',
      }).success
    ).toBe(false)
  })

  it('normalizes empty notes to null (explicit clear)', () => {
    const parsed = createActivitySchema.safeParse({
      activity_type_id: UUID,
      activity_date: ISO,
      title: 'a',
      notes: '  ',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.notes).toBeNull()
  })

  it('rejects notes over 5000 chars (contract max)', () => {
    expect(
      createActivitySchema.safeParse({
        activity_type_id: UUID,
        activity_date: ISO,
        title: 'a',
        notes: 'n'.repeat(5001),
      }).success
    ).toBe(false)
  })
})

describe('updateActivitySchema', () => {
  it('requires a guid id and allows partial payloads', () => {
    expect(updateActivitySchema.safeParse({ id: UUID }).success).toBe(true)
    expect(updateActivitySchema.safeParse({ id: 'bad' }).success).toBe(false)
    expect(updateActivitySchema.safeParse({ title: 'renamed' }).success).toBe(false)
  })
})

describe('activityFiltersSchema', () => {
  it('accepts the DoD shape: type + date range + search', () => {
    const parsed = activityFiltersSchema.safeParse({
      activity_type_id: UUID,
      date_from: '2026-01-01',
      date_to: '2026-01-31',
      search: 'cafe',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.date_from).toBe('2026-01-01T00:00:00.000Z')
      expect(parsed.data.date_to).toBe('2026-01-31T00:00:00.000Z')
    }
  })

  it('maps empty strings to undefined (absent filters)', () => {
    const parsed = activityFiltersSchema.safeParse({
      activity_type_id: '',
      date_from: '',
      date_to: '',
      search: '',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data).toEqual({})
    }
  })

  it('rejects a non-guid type filter', () => {
    expect(activityFiltersSchema.safeParse({ activity_type_id: 'nope' }).success).toBe(false)
  })
})

describe('participant schemas', () => {
  it('add requires both guids, accepts optional date/notes', () => {
    expect(addParticipantSchema.safeParse({ activity_id: UUID, user_id: UUID }).success).toBe(true)
    expect(
      addParticipantSchema.safeParse({
        activity_id: UUID,
        user_id: UUID,
        attended_at: '2026-05-04',
        notes: '  ',
      }).success
    ).toBe(true)
    expect(addParticipantSchema.safeParse({ activity_id: UUID }).success).toBe(false)
  })

  it('attended_at empty → null (clear), invalid → rejected', () => {
    const parsed = addParticipantSchema.safeParse({
      activity_id: UUID,
      user_id: UUID,
      attended_at: '',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.attended_at).toBeNull()

    expect(
      addParticipantSchema.safeParse({
        activity_id: UUID,
        user_id: UUID,
        attended_at: 'yesterday',
      }).success
    ).toBe(false)
  })

  it('remove is keyed by the unique pair', () => {
    expect(removeParticipantSchema.safeParse({ activity_id: UUID, user_id: UUID }).success).toBe(
      true
    )
    expect(removeParticipantSchema.safeParse({ activity_id: UUID }).success).toBe(false)
  })
})

describe('activity type schemas', () => {
  it('create: name required (contract message), max 150; description normalized', () => {
    const parsed = createActivityTypeSchema.safeParse({
      name: ' Mentor Session ',
      description: '',
      is_active: 'true',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.name).toBe('Mentor Session')
      expect(parsed.data.description).toBeNull()
      expect(parsed.data.is_active).toBe(true)
    }

    expect(createActivityTypeSchema.safeParse({ name: '' }).success).toBe(false)
    expect(createActivityTypeSchema.safeParse({ name: 'x'.repeat(151) }).success).toBe(false)
  })

  it("create: is_active 'false' string coerces; absent stays undefined", () => {
    const off = createActivityTypeSchema.safeParse({ name: 'a', is_active: 'false' })
    expect(off.success).toBe(true)
    if (off.success) expect(off.data.is_active).toBe(false)

    const absent = createActivityTypeSchema.safeParse({ name: 'a', is_active: '' })
    expect(absent.success).toBe(true)
    if (absent.success) expect(absent.data.is_active).toBeUndefined()
  })

  it('update: id required, everything else optional', () => {
    expect(updateActivityTypeSchema.safeParse({ id: UUID }).success).toBe(true)
    expect(updateActivityTypeSchema.safeParse({ id: UUID, name: 'Renamed' }).success).toBe(true)
    expect(updateActivityTypeSchema.safeParse({ name: 'no id' }).success).toBe(false)
  })
})
