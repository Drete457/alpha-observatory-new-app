import { describe, expect, it } from 'vitest'
import {
  capitalizeName,
  convertTimestamp,
  isoToMysql,
  isValidIp,
  isValidTimezone,
  normalizeContactType,
  normalizeCountryCode,
  normalizeEmail,
  normalizeGender,
  normalizeGenericSetting,
  normalizeGroupAge,
  normalizeImageUrl,
  normalizeMediaList,
  normalizePendingStatus,
  normalizeSocialEntries,
  normalizeUserStatus,
  trimToNull,
} from '@/server/migration/transform'

describe('trimToNull', () => {
  it('trims, rejects empty and non-strings, caps length', () => {
    expect(trimToNull('  hi  ')).toBe('hi')
    expect(trimToNull('   ')).toBeNull()
    expect(trimToNull(42)).toBeNull()
    expect(trimToNull(null)).toBeNull()
    expect(trimToNull('abcdef', 3)).toBe('abc')
  })
})

describe('convertTimestamp (mapping §Exemplo)', () => {
  it('epoch ms → ISO milliseconds', () => {
    expect(convertTimestamp(1609459200000)).toBe('2021-01-01T00:00:00.000Z')
  })
  it('Firebase {seconds,nanoseconds} object', () => {
    expect(convertTimestamp({ seconds: 1609459200, nanoseconds: 123456789 })).toBe(
      '2021-01-01T00:00:00.123Z'
    )
    expect(convertTimestamp({ seconds: 1609459200 })).toBe('2021-01-01T00:00:00.000Z')
  })
  it('ISO string passthrough, garbage → null, nullish → null', () => {
    expect(convertTimestamp('2021-01-01T00:00:00.000Z')).toBe('2021-01-01T00:00:00.000Z')
    expect(convertTimestamp('not-a-date')).toBeNull()
    expect(convertTimestamp(null)).toBeNull()
    expect(convertTimestamp(undefined)).toBeNull()
    expect(convertTimestamp({})).toBeNull()
    expect(convertTimestamp(Number.NaN)).toBeNull()
  })
  it('isoToMysql renders the DATETIME literal', () => {
    expect(isoToMysql('2021-01-01T00:00:00.123Z')).toBe('2021-01-01 00:00:00.123')
  })
})

describe('normalizeEmail', () => {
  it('lowercases and trims valid emails', () => {
    expect(normalizeEmail('  Foo.Bar+tag@Example.COM ')).toBe('foo.bar+tag@example.com')
  })
  it('invalid formats → null', () => {
    expect(normalizeEmail('nope')).toBeNull()
    expect(normalizeEmail('a@b')).toBeNull()
    expect(normalizeEmail('a b@c.de')).toBeNull()
    expect(normalizeEmail('')).toBeNull()
    expect(normalizeEmail(null)).toBeNull()
  })
})

describe('normalizeImageUrl', () => {
  it('accepts absolute http(s), rejects junk', () => {
    expect(normalizeImageUrl('https://x.test/a.png')).toBe('https://x.test/a.png')
    expect(normalizeImageUrl('http://x.test')).toBe('http://x.test/')
    expect(normalizeImageUrl('not-a-url')).toBeNull()
    expect(normalizeImageUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeImageUrl('')).toBeNull()
  })
})

describe('capitalizeName (mapping §Exemplo)', () => {
  it('capitalizes each word, keeps connector exceptions lowercase', () => {
    expect(capitalizeName('joão da silva')).toBe('João da Silva')
    expect(capitalizeName('MARIA DE OLIVEIRA')).toBe('Maria de Oliveira')
    expect(capitalizeName('carlos dos santos e costa')).toBe('Carlos dos Santos e Costa')
    expect(capitalizeName('  van  berg  ')).toBe('Van Berg') // first word always capitalizes
    expect(capitalizeName('')).toBeNull()
    expect(capitalizeName(null)).toBeNull()
  })
})

describe('enum normalizers (mapping §Normalização)', () => {
  it('gender: m/M/f/other/pns + fallback flag', () => {
    expect(normalizeGender('m')).toEqual({ value: 'male', fallback: false })
    expect(normalizeGender('Female')).toEqual({ value: 'female', fallback: false })
    expect(normalizeGender('PNS')).toEqual({ value: 'prefer_not_to_say', fallback: false })
    expect(normalizeGender(null)).toEqual({ value: null, fallback: false })
    const bad = normalizeGender('unknown-gender')
    expect(bad.value).toBeNull()
    expect(bad.fallback).toBe(true)
    expect(bad.original).toBe('unknown-gender')
  })
  it('group_age: 18a25 / 26_35 / 50mais forms', () => {
    expect(normalizeGroupAge('18a25').value).toBe('18-25')
    expect(normalizeGroupAge('26_35').value).toBe('26-35')
    expect(normalizeGroupAge('50mais').value).toBe('50+')
    expect(normalizeGroupAge('99').fallback).toBe(true)
  })
  it('contact_type: vol/ben/Voluntário/parceiro forms', () => {
    expect(normalizeContactType('vol').value).toBe('volunteer')
    expect(normalizeContactType('Voluntário').value).toBe('volunteer')
    expect(normalizeContactType('ben').value).toBe('beneficiary')
    expect(normalizeContactType('outro').value).toBe('other')
    expect(normalizeContactType('??').fallback).toBe(true)
  })
  it('status: ativo→active; unknown→inactive+fallback; null→active default', () => {
    expect(normalizeUserStatus('ativo').value).toBe('active')
    expect(normalizeUserStatus('suspenso').value).toBe('suspended')
    expect(normalizeUserStatus('weird').value).toBe('inactive')
    expect(normalizeUserStatus('weird').fallback).toBe(true)
    expect(normalizeUserStatus('').value).toBe('active')
    expect(normalizeUserStatus(null).value).toBe('active')
  })
  it('pending status: contract values; unknown → pending + fallback', () => {
    expect(normalizePendingStatus('Approved').value).toBe('approved')
    expect(normalizePendingStatus('weird').value).toBe('pending')
    expect(normalizePendingStatus('weird').fallback).toBe(true)
  })
})

describe('reference validators', () => {
  it('country code: uppercase ISO-2 only', () => {
    expect(normalizeCountryCode('pt')).toBe('PT')
    expect(normalizeCountryCode(' USA ')).toBeNull()
    expect(normalizeCountryCode('NARNIA')).toBeNull()
  })
  it('timezone: Intl IANA probe', () => {
    expect(isValidTimezone('Europe/Lisbon')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
    expect(isValidTimezone(null)).toBe(false)
  })
  it('ip: strict v4 + v6, rejects junk', () => {
    expect(isValidIp('203.0.113.7')).toBe(true)
    expect(isValidIp('999.1.1.1')).toBe(false)
    expect(isValidIp('2001:db8::1')).toBe(true)
    expect(isValidIp('::1')).toBe(true)
    expect(isValidIp('2001:db8:::1')).toBe(false)
    expect(isValidIp('not-an-ip')).toBe(false)
  })
})

describe('array normalizers', () => {
  it('mediaContacted: trim+lowercase+dedupe, non-arrays → []', () => {
    expect(normalizeMediaList(['WhatsApp', 'Email', ' email ', '', 42])).toEqual([
      'whatsapp',
      'email',
    ])
    expect(normalizeMediaList('nope')).toEqual([])
  })
  it('social strings vs socialInfo objects; socialInfo wins when present', () => {
    expect(normalizeSocialEntries(['Instagram', 'twitter'], undefined)).toEqual([
      { platform: 'instagram', handle: null },
      { platform: 'twitter', handle: null },
    ])
    const objs = normalizeSocialEntries(undefined, [
      { platform: ' Instagram ', handle: '  @maria ' },
      { platform: 'facebook', handle: '' },
      { bad: true },
    ])
    expect(objs).toEqual([
      { platform: 'instagram', handle: '@maria' },
      { platform: 'facebook', handle: null },
    ])
    expect(normalizeSocialEntries(undefined, [])).toEqual([])
  })
})

describe('normalizeGenericSetting', () => {
  it('infers string/number/boolean/json and lowercases the key', () => {
    expect(normalizeGenericSetting({ id: 'K1', value: 'x' })).toMatchObject({
      id: 'k1',
      type: 'string',
      inferred: true,
    })
    expect(normalizeGenericSetting({ id: 'k2', value: 12 })).toMatchObject({ type: 'number' })
    expect(normalizeGenericSetting({ id: 'k3', value: true })).toMatchObject({ type: 'boolean' })
    expect(normalizeGenericSetting({ id: 'k4', value: { a: 1 } })).toMatchObject({ type: 'json' })
  })
  it('explicit type is kept; coercion mismatch degrades to string', () => {
    expect(normalizeGenericSetting({ id: 'k', value: '5', type: 'number' })).toMatchObject({
      type: 'number',
      value: 5,
      inferred: false,
    })
    expect(normalizeGenericSetting({ id: 'k', value: 'abc', type: 'number' })).toMatchObject({
      type: 'string',
      value: 'abc',
    })
    expect(normalizeGenericSetting({ id: 'k', value: 'maybe', type: 'boolean' })).toMatchObject({
      type: 'string',
      value: 'maybe',
    })
  })
  it('keyless → null', () => {
    expect(normalizeGenericSetting({ id: '  ' })).toBeNull()
  })
})
