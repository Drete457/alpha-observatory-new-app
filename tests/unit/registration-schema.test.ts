import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { logger } from '@/lib/logger'
import {
  collaboratorSearchSchema,
  registrationFormClientSchema,
  submitRegistrationSchema,
} from '@/features/registration/schemas/registration.schema'

const valid = {
  full_name: 'Ana Silva',
  email: 'ana@example.test',
  turnstileToken: 'tok',
}

describe('submitRegistrationSchema', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('accepts a minimal valid payload', () => {
    const result = submitRegistrationSchema.safeParse(valid)
    expect(result.success).toBe(true)
  })

  it('trims full_name and normalizes email (trim + lowercase, §3.6 parity)', () => {
    const result = submitRegistrationSchema.parse({
      ...valid,
      full_name: '  Ana Silva  ',
      email: '  ANA@Example.TEST ',
    })
    expect(result.full_name).toBe('Ana Silva')
    expect(result.email).toBe('ana@example.test')
  })

  it('rejects missing/blank name, invalid email and empty turnstile token', () => {
    expect(submitRegistrationSchema.safeParse({ ...valid, full_name: '   ' }).success).toBe(false)
    expect(submitRegistrationSchema.safeParse({ ...valid, email: 'not-an-email' }).success).toBe(
      false
    )
    expect(submitRegistrationSchema.safeParse({ ...valid, turnstileToken: '' }).success).toBe(false)
    const missing = submitRegistrationSchema.safeParse({ email: valid.email })
    expect(missing.success).toBe(false)
    if (!missing.success) {
      expect(missing.error.issues.map((i) => i.path[0])).toEqual(
        expect.arrayContaining(['full_name', 'turnstileToken'])
      )
    }
  })

  it('rejects oversized strings (255 name / 320 email / 255 occupation)', () => {
    expect(
      submitRegistrationSchema.safeParse({ ...valid, full_name: 'a'.repeat(256) }).success
    ).toBe(false)
    expect(
      // 316 local + 5 domain = 321 chars → over the 320 contract limit
      submitRegistrationSchema.safeParse({ ...valid, email: `${'a'.repeat(316)}@b.pt` }).success
    ).toBe(false)
    expect(
      submitRegistrationSchema.safeParse({ ...valid, occupation: 'o'.repeat(256) }).success
    ).toBe(false)
  })

  describe('firebase-mapping normalizations', () => {
    it('gender: legacy spellings map to canonical values (case-insensitive)', () => {
      for (const [input, expected] of [
        ['m', 'male'],
        ['F', 'female'],
        [' Male ', 'male'],
        ['o', 'other'],
        ['PNS', 'prefer_not_to_say'],
        ['prefer_not_to_say', 'prefer_not_to_say'],
      ] as const) {
        expect(submitRegistrationSchema.parse({ ...valid, gender: input }).gender).toBe(expected)
      }
    })

    it('group_age: 18a25/18_25/50mais variants normalize', () => {
      for (const [input, expected] of [
        ['18a25', '18-25'],
        ['26_35', '26-35'],
        ['36-50', '36-50'],
        ['50mais', '50+'],
      ] as const) {
        expect(submitRegistrationSchema.parse({ ...valid, group_age: input }).group_age).toBe(
          expected
        )
      }
    })

    it('contact_type: vol/ben/par/outro + localized spellings normalize', () => {
      for (const [input, expected] of [
        ['vol', 'volunteer'],
        ['Voluntário', 'volunteer'],
        ['ben', 'beneficiary'],
        ['par', 'partner'],
        ['Outro', 'other'],
      ] as const) {
        expect(submitRegistrationSchema.parse({ ...valid, contact_type: input }).contact_type).toBe(
          expected
        )
      }
    })

    it('empty enum strings normalize to absent (treated as not provided)', () => {
      const parsed = submitRegistrationSchema.parse({
        ...valid,
        gender: '',
        group_age: '  ',
        contact_type: '',
      })
      expect(parsed.gender).toBeUndefined()
      expect(parsed.group_age).toBeUndefined()
      expect(parsed.contact_type).toBeUndefined()
    })

    it('unknown enum values become NULL + logger.warn, never a hard error', () => {
      const parsed = submitRegistrationSchema.parse({ ...valid, gender: 'alien' })
      expect(parsed.gender).toBeNull()
      expect(logger.warn).toHaveBeenCalled()
      expect(submitRegistrationSchema.safeParse({ ...valid, gender: 'alien' }).success).toBe(true)
    })
  })

  it('empty optional strings are treated as absent (uuid/local_hour/occupation/date)', () => {
    const parsed = submitRegistrationSchema.parse({
      ...valid,
      country_id: '',
      local_hour: '',
      occupation: '   ',
      first_activity_date: '',
    })
    expect(parsed.country_id).toBeUndefined()
    expect(parsed.local_hour).toBeUndefined()
    expect(parsed.occupation).toBeUndefined()
    expect(parsed.first_activity_date).toBeUndefined()
  })

  it('rejects malformed uuids and non-ISO dates (tampered payloads)', () => {
    expect(submitRegistrationSchema.safeParse({ ...valid, country_id: 'not-a-uuid' }).success).toBe(
      false
    )
    expect(
      submitRegistrationSchema.safeParse({ ...valid, first_activity_date: '01/05/2024' }).success
    ).toBe(false)
    expect(
      submitRegistrationSchema.safeParse({ ...valid, first_activity_date: '2024-05-01T10:00:00Z' })
        .success
    ).toBe(true)
  })

  it('media_contacted accepts arrays or CSV strings; empties collapse to undefined', () => {
    expect(
      submitRegistrationSchema.parse({ ...valid, media_contacted: ['email', ' fb '] })
        .media_contacted
    ).toEqual(['email', 'fb'])
    expect(
      submitRegistrationSchema.parse({ ...valid, media_contacted: 'email, , facebook' })
        .media_contacted
    ).toEqual(['email', 'facebook'])
    expect(
      submitRegistrationSchema.parse({ ...valid, media_contacted: '  ' }).media_contacted
    ).toBeUndefined()
  })

  it('strips unknown extra keys (honeypot website is handled service-side)', () => {
    const parsed = submitRegistrationSchema.parse({ ...valid, website: 'spam', evil: 1 })
    expect('website' in parsed).toBe(false)
    expect('evil' in parsed).toBe(false)
  })
})

describe('registrationFormClientSchema (client mirror)', () => {
  it('is identical except turnstileToken becomes optional pre-widget-mount', () => {
    expect(registrationFormClientSchema.safeParse({ ...valid, turnstileToken: '' }).success).toBe(
      true
    )
    expect(registrationFormClientSchema.safeParse({ ...valid }).success).toBe(true)
    // Everything else still enforced client-side (parity with the server).
    expect(registrationFormClientSchema.safeParse({ ...valid, email: 'nope' }).success).toBe(false)
  })

  it('contacted_by_id: UUID accepted, blank collapses to absent, garbage rejected', () => {
    const id = '3f9a6b2c-1111-4222-8333-944455556666'
    expect(submitRegistrationSchema.parse({ ...valid, contacted_by_id: id }).contacted_by_id).toBe(
      id
    )
    expect(
      submitRegistrationSchema.parse({ ...valid, contacted_by_id: '' }).contacted_by_id
    ).toBeUndefined()
    expect(
      submitRegistrationSchema.safeParse({ ...valid, contacted_by_id: 'not-a-uuid' }).success
    ).toBe(false)
  })
})

describe('collaboratorSearchSchema (public picker query caps)', () => {
  it('accepts empty query, trims q, coerces limit', () => {
    expect(collaboratorSearchSchema.parse({}).q).toBeUndefined()
    expect(collaboratorSearchSchema.parse({ q: '  ana ' }).q).toBe('ana')
    expect(collaboratorSearchSchema.parse({ q: '   ' }).q).toBeUndefined()
    expect(collaboratorSearchSchema.parse({ limit: '20' }).limit).toBe(20)
  })

  it('rejects oversized q (>100), limit outside 1..50 and non-integer limits', () => {
    expect(collaboratorSearchSchema.safeParse({ q: 'a'.repeat(101) }).success).toBe(false)
    expect(collaboratorSearchSchema.safeParse({ limit: '51' }).success).toBe(false)
    expect(collaboratorSearchSchema.safeParse({ limit: '0' }).success).toBe(false)
    expect(collaboratorSearchSchema.safeParse({ limit: '2.5' }).success).toBe(false)
  })
})
