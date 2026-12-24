import { describe, expect, it } from 'vitest'
import {
  createUserSchema,
  deleteUserSchema,
  paginationSchema,
  updateUserSchema,
  userFiltersSchema,
} from '@/features/users/schemas/user.schema'

const ROLE_ID = '10000000-0000-4000-8000-000000000001'
const USER_ID = 'e2e00000-0000-4000-8000-000000000001'

function baseCreate(overrides: Record<string, unknown> = {}) {
  return {
    full_name: 'Test User',
    email: 'Test@Example.COM',
    role_id: ROLE_ID,
    ...overrides,
  }
}

describe('createUserSchema', () => {
  it('accepts the minimal payload and normalizes email', () => {
    const parsed = createUserSchema.safeParse(baseCreate())
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.email).toBe('test@example.com')
      expect(parsed.data.full_name).toBe('Test User')
    }
  })

  it('trims full_name', () => {
    const parsed = createUserSchema.safeParse(baseCreate({ full_name: '  Ana  ' }))
    expect(parsed.success && parsed.data.full_name).toBe('Ana')
  })

  it('rejects missing full_name / email / role_id with friendly messages', () => {
    const noName = createUserSchema.safeParse({ email: 'a@b.co', role_id: ROLE_ID })
    expect(!noName.success && noName.error.issues[0]?.message).toBe('Full name is required')

    const noEmail = createUserSchema.safeParse({ full_name: 'X', role_id: ROLE_ID })
    expect(!noEmail.success && noEmail.error.issues[0]?.message).toBe('Invalid email address')

    const noRole = createUserSchema.safeParse({ full_name: 'X', email: 'a@b.co' })
    expect(!noRole.success && noRole.error.issues[0]?.message).toBe('Role is required')
  })

  it('rejects blank full_name and non-guid role_id', () => {
    expect(createUserSchema.safeParse(baseCreate({ full_name: '   ' })).success).toBe(false)
    expect(createUserSchema.safeParse(baseCreate({ role_id: 'role-1' })).success).toBe(false)
  })

  it('maps empty string → null for optional text/enum columns (clear semantics)', () => {
    const parsed = createUserSchema.safeParse(
      baseCreate({ local_hour: '', gender: '', status: '', occupation: '' })
    )
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.local_hour).toBeNull()
      expect(parsed.data.gender).toBeNull()
      expect(parsed.data.status).toBeNull()
      expect(parsed.data.occupation).toBeNull()
    }
  })

  it('maps empty string → null for guid reference columns', () => {
    const parsed = createUserSchema.safeParse(
      baseCreate({ country_id: '', followed_by_id: '', contacted_by_id: '' })
    )
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.country_id).toBeNull()
      expect(parsed.data.followed_by_id).toBeNull()
      expect(parsed.data.contacted_by_id).toBeNull()
    }
  })

  it('rejects invalid guid / enum / date values with field-level messages', () => {
    const badCountry = createUserSchema.safeParse(baseCreate({ country_id: 'xx' }))
    expect(!badCountry.success && badCountry.error.issues[0]?.message).toBe('Invalid country')

    const badGender = createUserSchema.safeParse(baseCreate({ gender: 'M' }))
    expect(!badGender.success && badGender.error.issues[0]?.message).toBe('Invalid gender')

    const badDate = createUserSchema.safeParse(baseCreate({ first_activity_date: '01/02/2024' }))
    expect(!badDate.success && badDate.error.issues[0]?.message).toBe('Invalid date')
  })

  it('splits media_contacted CSV and trims/cleans items', () => {
    const parsed = createUserSchema.safeParse(
      baseCreate({ media_contacted: ' facebook ,, instagram ' })
    )
    expect(parsed.success && parsed.data.media_contacted).toEqual(['facebook', 'instagram'])
  })

  it('converts date-only input to midnight UTC ISO; passes full ISO through', () => {
    const parsed = createUserSchema.safeParse(baseCreate({ first_activity_date: '2024-03-09' }))
    expect(parsed.success && parsed.data.first_activity_date).toBe('2024-03-09T00:00:00.000Z')

    const iso = createUserSchema.safeParse(
      baseCreate({ first_activity_date: '2024-03-09T10:30:00.000Z' })
    )
    expect(iso.success && iso.data.first_activity_date).toBe('2024-03-09T10:30:00.000Z')
  })

  it('rejects legacy firebase enum spellings (admins use canonical options)', () => {
    expect(createUserSchema.safeParse(baseCreate({ gender: 'M ' })).success).toBe(false)
    expect(createUserSchema.safeParse(baseCreate({ contact_type: 'Volunteer' })).success).toBe(
      false
    )
    expect(createUserSchema.safeParse(baseCreate({ group_age: 'under 18' })).success).toBe(false)
  })

  it('enforces max lengths (full_name 255, local_hour 100)', () => {
    expect(createUserSchema.safeParse(baseCreate({ full_name: 'x'.repeat(256) })).success).toBe(
      false
    )
    expect(createUserSchema.safeParse(baseCreate({ local_hour: 'x'.repeat(101) })).success).toBe(
      false
    )
  })
})

describe('updateUserSchema', () => {
  it('requires only id (guid); all create fields optional', () => {
    const parsed = updateUserSchema.safeParse({ id: USER_ID, status: 'suspended' })
    expect(parsed.success).toBe(true)
    expect(!updateUserSchema.safeParse({ status: 'active' }).success).toBe(true)
    expect(updateUserSchema.safeParse({ id: 'nope' }).success).toBe(false)
  })

  it('validates present fields with the create rules', () => {
    expect(updateUserSchema.safeParse({ id: USER_ID, email: 'bad' }).success).toBe(false)
    // role_id has no empty→null preprocessing: '' (or null) fails the guid rule.
    expect(updateUserSchema.safeParse({ id: USER_ID, role_id: '' }).success).toBe(false)
    expect(updateUserSchema.safeParse({ id: USER_ID, role_id: null }).success).toBe(false)
    // Optional columns DO accept explicit null (clear).
    expect(updateUserSchema.safeParse({ id: USER_ID, occupation: null }).success).toBe(true)
  })
})

describe('deleteUserSchema', () => {
  it('accepts a guid id, rejects anything else', () => {
    expect(deleteUserSchema.safeParse({ id: USER_ID }).success).toBe(true)
    expect(deleteUserSchema.safeParse({ id: '1' }).success).toBe(false)
    expect(deleteUserSchema.safeParse({}).success).toBe(false)
  })
})

describe('userFiltersSchema', () => {
  it('maps empty string → undefined (NOT null) so eq() comparisons stay clean', () => {
    const parsed = userFiltersSchema.safeParse({ status: '', search: '  ', role_id: '' })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.status).toBeUndefined()
      expect(parsed.data.search).toBeUndefined()
      expect(parsed.data.role_id).toBeUndefined()
    }
  })

  it('trims search and validates enums/guids when set', () => {
    const ok = userFiltersSchema.safeParse({ search: '  ana ', status: 'active', role_id: ROLE_ID })
    expect(ok.success && ok.data.search).toBe('ana')

    expect(userFiltersSchema.safeParse({ status: 'deleted' }).success).toBe(false)
    expect(userFiltersSchema.safeParse({ role_id: 'x' }).success).toBe(false)
  })

  it('normalizes created_after/created_before dates', () => {
    const parsed = userFiltersSchema.safeParse({ created_after: '2024-01-02' })
    expect(parsed.success && parsed.data.created_after).toBe('2024-01-02T00:00:00.000Z')
  })
})

describe('paginationSchema', () => {
  it('coerces string limit and clamps 1..100', () => {
    expect(paginationSchema.safeParse({ limit: '20' }).success).toBe(true)
    expect(paginationSchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(paginationSchema.safeParse({ limit: 101 }).success).toBe(false)
    expect(paginationSchema.safeParse({ limit: 'abc' }).success).toBe(false)
  })

  it('treats empty cursor as absent and caps length at 64', () => {
    expect(paginationSchema.safeParse({ cursor: '' }).data?.cursor).toBeUndefined()
    expect(paginationSchema.safeParse({ cursor: 'a'.repeat(65) }).success).toBe(false)
    expect(paginationSchema.safeParse({ cursor: 'YWJjZA==' }).data?.cursor).toBe('YWJjZA==')
  })
})
