import { describe, expect, it } from 'vitest'
import {
  coerceSettingValue,
  createCountrySchema,
  deleteCountrySchema,
  deleteGenericSettingSchema,
  isValidValueForType,
  setRolePermissionsSchema,
  updateCountrySchema,
  upsertGenericSettingSchema,
} from '@/features/administration/schemas/settings.schema'
import { settingValuePreview, settingValueToText } from '@/features/administration/lib/display'

function firstIssue(result: {
  success: false
  error: { issues: Array<{ message: string; path: PropertyKey[] }> }
}) {
  return result.error.issues[0]!
}

describe('upsertGenericSettingSchema', () => {
  it('accepts the minimal payload and lowercases/trims the key', () => {
    const parsed = upsertGenericSettingSchema.parse({
      id: '  APP_Name ',
      type: 'string',
      value: 'Alpha',
    })
    expect(parsed.id).toBe('app_name')
    expect(parsed.value).toBe('Alpha')
  })

  it('rejects a blank or oversized key', () => {
    expect(
      upsertGenericSettingSchema.safeParse({ id: '   ', type: 'string', value: 'x' }).success
    ).toBe(false)
    expect(
      upsertGenericSettingSchema.safeParse({ id: 'k'.repeat(101), type: 'string', value: 'x' })
        .success
    ).toBe(false)
  })

  it('rejects an unknown type with the contract-style message', () => {
    const res = upsertGenericSettingSchema.safeParse({ id: 'k', type: 'date', value: 'x' })
    expect(res.success).toBe(false)
    if (!res.success) expect(firstIssue(res).path).toContain('type')
  })

  it('requires a non-empty value', () => {
    const res = upsertGenericSettingSchema.safeParse({ id: 'k', type: 'string', value: '' })
    expect(res.success).toBe(false)
    if (!res.success) expect(firstIssue(res).path).toContain('value')
  })

  it('type↔value: number rejects text, accepts integers/floats/negatives', () => {
    expect(isValidValueForType('number', 'abc')).toBe(false)
    expect(isValidValueForType('number', '-12.5')).toBe(true)
    const res = upsertGenericSettingSchema.safeParse({ id: 'k', type: 'number', value: 'abc' })
    expect(res.success).toBe(false)
    if (!res.success) {
      expect(firstIssue(res).message).toBe('Value must be a number')
      expect(firstIssue(res).path).toEqual(['value'])
    }
  })

  it('type↔value: boolean only accepts true/false spellings', () => {
    expect(isValidValueForType('boolean', 'TRUE')).toBe(false)
    expect(isValidValueForType('boolean', 'false')).toBe(true)
    expect(
      upsertGenericSettingSchema.safeParse({ id: 'k', type: 'boolean', value: 'yes' }).success
    ).toBe(false)
  })

  it('type↔value: json requires parseable JSON, string accepts anything', () => {
    expect(isValidValueForType('json', '{"a":1}')).toBe(true)
    expect(isValidValueForType('json', '{oops')).toBe(false)
    expect(
      upsertGenericSettingSchema.safeParse({ id: 'k', type: 'json', value: '[1, 2]' }).success
    ).toBe(true)
    expect(
      upsertGenericSettingSchema.safeParse({ id: 'k', type: 'string', value: '{oops' }).success
    ).toBe(true)
  })

  it("description: '' → null (clear), text trimmed, >255 rejected", () => {
    expect(
      upsertGenericSettingSchema.parse({ id: 'k', type: 'string', value: 'v', description: '  ' })
        .description
    ).toBeNull()
    expect(
      upsertGenericSettingSchema.parse({ id: 'k', type: 'string', value: 'v', description: ' hi ' })
        .description
    ).toBe('hi')
    expect(
      upsertGenericSettingSchema.safeParse({
        id: 'k',
        type: 'string',
        value: 'v',
        description: 'x'.repeat(256),
      }).success
    ).toBe(false)
  })
})

describe('coerceSettingValue', () => {
  it('maps validated text to the typed JSON payload', () => {
    expect(coerceSettingValue('string', 'hi')).toBe('hi')
    expect(coerceSettingValue('number', '42.5')).toBe(42.5)
    expect(coerceSettingValue('boolean', 'true')).toBe(true)
    expect(coerceSettingValue('boolean', 'false')).toBe(false)
    expect(coerceSettingValue('json', '{"a":[1]}')).toEqual({ a: [1] })
  })
})

describe('delete schemas', () => {
  it('generic setting delete normalizes the key like upsert', () => {
    expect(deleteGenericSettingSchema.parse({ id: ' My_Key ' }).id).toBe('my_key')
    expect(deleteGenericSettingSchema.safeParse({ id: '' }).success).toBe(false)
  })

  it('country delete requires a guid id', () => {
    expect(deleteCountrySchema.safeParse({ id: 'not-a-guid' }).success).toBe(false)
    expect(
      deleteCountrySchema.safeParse({ id: '0e8f1c6a-0000-4000-8000-000000000001' }).success
    ).toBe(true)
  })
})

describe('country schemas', () => {
  const valid = { name: 'Portugal', code: 'PT', timezone: 'Europe/Lisbon' }

  it('accepts the minimal payload; code uppercases and name trims (firebase-mapping)', () => {
    const parsed = createCountrySchema.parse({
      name: '  Portugal ',
      code: 'pt',
      timezone: ' Europe/Lisbon ',
    })
    expect(parsed.name).toBe('Portugal')
    expect(parsed.code).toBe('PT')
    expect(parsed.timezone).toBe('Europe/Lisbon')
  })

  it('rejects non-2-char codes', () => {
    expect(createCountrySchema.safeParse({ ...valid, code: 'P' }).success).toBe(false)
    expect(createCountrySchema.safeParse({ ...valid, code: 'PRT' }).success).toBe(false)
  })

  it('rejects blank names', () => {
    expect(createCountrySchema.safeParse({ ...valid, name: '   ' }).success).toBe(false)
  })

  it('validates IANA timezones via Intl (zod 4.6 ships no iso.ianaTimeZone)', () => {
    expect(createCountrySchema.safeParse({ ...valid, timezone: 'Mars/Olympus' }).success).toBe(
      false
    )
    expect(createCountrySchema.safeParse({ ...valid, timezone: 'UTC' }).success).toBe(true)
  })

  it("is_active coerces 'true'/'false' strings (select payloads)", () => {
    expect(createCountrySchema.parse({ ...valid, is_active: 'false' }).is_active).toBe(false)
    expect(createCountrySchema.parse({ ...valid, is_active: true }).is_active).toBe(true)
    expect(createCountrySchema.parse({ ...valid }).is_active).toBeUndefined()
  })

  it('update requires a guid id on top of the create fields', () => {
    expect(updateCountrySchema.safeParse(valid).success).toBe(false)
    expect(
      updateCountrySchema.safeParse({ id: '0e8f1c6a-0000-4000-8000-000000000001', ...valid })
        .success
    ).toBe(true)
  })
})

describe('setRolePermissionsSchema', () => {
  const P1 = '20000000-0000-4000-8000-000000000001'
  const P2 = '20000000-0000-4000-8000-000000000002'

  it('accepts a role guid + permission id list', () => {
    const parsed = setRolePermissionsSchema.parse({
      role_id: '0e8f1c6a-0000-4000-8000-000000000001',
      permission_ids: [P1, P2],
    })
    expect(parsed.permission_ids).toEqual([P1, P2])
  })

  it('accepts an EMPTY list (remove all permissions) — DoD full replacement', () => {
    expect(
      setRolePermissionsSchema.safeParse({
        role_id: '0e8f1c6a-0000-4000-8000-000000000001',
        permission_ids: [],
      }).success
    ).toBe(true)
  })

  it('de-duplicates ids defensively', () => {
    const parsed = setRolePermissionsSchema.parse({
      role_id: '0e8f1c6a-0000-4000-8000-000000000001',
      permission_ids: [P1, P2, P1],
    })
    expect(parsed.permission_ids).toEqual([P1, P2])
  })

  it('rejects non-guid role or permission ids', () => {
    expect(setRolePermissionsSchema.safeParse({ role_id: 'x', permission_ids: [] }).success).toBe(
      false
    )
    expect(
      setRolePermissionsSchema.safeParse({
        role_id: '0e8f1c6a-0000-4000-8000-000000000001',
        permission_ids: ['nope'],
      }).success
    ).toBe(false)
  })
})

describe('display helpers', () => {
  it('settingValueToText round-trips each type', () => {
    expect(settingValueToText('hi', 'string')).toBe('hi')
    expect(settingValueToText(42.5, 'number')).toBe('42.5')
    expect(settingValueToText(true, 'boolean')).toBe('true')
    expect(settingValueToText(false, 'boolean')).toBe('false')
    expect(settingValueToText(null, 'boolean')).toBe('')
    expect(settingValueToText({ a: 1 }, 'json')).toBe('{\n  "a": 1\n}')
  })

  it('settingValuePreview keeps table rows single-line and bounded', () => {
    expect(settingValuePreview('short', 'string')).toBe('short')
    expect(settingValuePreview(undefined, 'string')).toBe('—')
    // pretty-printed JSON is whitespace-compacted for table rows.
    expect(settingValuePreview({ list: [1, 2, 3] }, 'json')).toBe('{ "list": [ 1, 2, 3 ] }')
    const long = settingValuePreview('x'.repeat(100), 'string')
    expect(long.length).toBeLessThanOrEqual(58)
    expect(long.endsWith('…')).toBe(true)
  })
})
