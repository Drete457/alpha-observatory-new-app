export const GENDER_VALUES = ['male', 'female', 'other', 'prefer_not_to_say'] as const
export const GROUP_AGE_VALUES = ['18-25', '26-35', '36-50', '50+'] as const
export const CONTACT_TYPE_VALUES = ['volunteer', 'beneficiary', 'partner', 'other'] as const
export const USER_STATUS_VALUES = ['active', 'inactive', 'suspended'] as const
export const PENDING_STATUS_VALUES = ['pending', 'approved', 'rejected'] as const
export const SETTING_TYPES = ['string', 'number', 'boolean', 'json'] as const

export type Gender = (typeof GENDER_VALUES)[number]
export type GroupAge = (typeof GROUP_AGE_VALUES)[number]
export type ContactType = (typeof CONTACT_TYPE_VALUES)[number]
export type UserStatus = (typeof USER_STATUS_VALUES)[number]
export type PendingStatus = (typeof PENDING_STATUS_VALUES)[number]
export type SettingType = (typeof SETTING_TYPES)[number]

/** Result of a normalization: value + whether a warning should be logged (mapping: "outro → NULL + warning"). */
export interface Normalized<T> {
  value: T | null
  /** Original raw value when `fallback` is set (for report warnings). */
  original?: unknown
  fallback: boolean
}

// ---------------------------------------------------------------------------
// scalars
// ---------------------------------------------------------------------------

/** trim(); '' / nullish → null; non-strings coerced only when already a string primitive. */
export function trimToNull(value: unknown, maxLength?: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (maxLength !== undefined && trimmed.length > maxLength) return trimmed.slice(0, maxLength)
  return trimmed
}

export function convertTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 23) + 'Z'
  }
  if (typeof value === 'object' && value !== null) {
    const v = value as { seconds?: unknown; nanoseconds?: unknown }
    if (typeof v.seconds === 'number') {
      const nano = typeof v.nanoseconds === 'number' ? v.nanoseconds : 0
      const ms = v.seconds * 1000 + nano / 1_000_000
      const d = new Date(ms)
      return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 23) + 'Z'
    }
  }
  if (typeof value === 'string') {
    const d = new Date(value)
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 23) + 'Z'
  }
  return null
}

/** ISO 'Z' string → mysql DATETIME literal (UTC wall time; client.ts timezone:'Z' contract). */
export function isoToMysql(iso: string): string {
  return iso.slice(0, 19).replace('T', ' ') + iso.slice(19, 23)
}

/** trim + lowercase + format check. Export email values are either valid-lowercase or null. */
export function normalizeEmail(value: unknown): string | null {
  const raw = trimToNull(value)
  if (raw === null) return null
  const email = raw.toLowerCase()
  // Practical contract email (matches the users schema philosophy): local@domain.tld+.
  const valid = /^[^\s@,;:<>"]+@[^\s@,;:<>"()]+\.[^\s@,;:<>()0-9][^\s@,;:<>()]*$/.test(email)
  return valid && email.length <= 320 ? email : null
}

export function normalizeImageUrl(value: unknown): string | null {
  const raw = trimToNull(value, 2048)
  if (raw === null) return null
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString().slice(0, 2048)
  } catch {
    /* fallthrough */
  }
  return null
}

// ---------------------------------------------------------------------------
// names
// ---------------------------------------------------------------------------

const NAME_EXCEPTIONS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'van', 'von', 'di'])

export function capitalizeName(value: unknown): string | null {
  const raw = trimToNull(value)
  if (raw === null) return null
  return raw
    .split(/\s+/)
    .map((word, i) => {
      const lower = word.toLowerCase()
      const cased = lower.charAt(0).toUpperCase() + lower.slice(1)
      return i > 0 && NAME_EXCEPTIONS.has(lower) ? lower : cased
    })
    .join(' ')
    .slice(0, 255)
}

const GENDER_MAP: Record<string, Gender> = {
  male: 'male',
  m: 'male',
  female: 'female',
  f: 'female',
  other: 'other',
  o: 'other',
  prefer_not_to_say: 'prefer_not_to_say',
  p: 'prefer_not_to_say',
  pns: 'prefer_not_to_say',
}

export function normalizeGender(value: unknown): Normalized<Gender> {
  const raw = trimToNull(value)
  if (raw === null) return { value: null, fallback: false }
  const mapped = GENDER_MAP[raw.toLowerCase()]
  if (mapped) return { value: mapped, fallback: false }
  return { value: null, original: raw, fallback: true }
}

const GROUP_AGE_MAP: Record<string, GroupAge> = {
  '18-25': '18-25',
  '18a25': '18-25',
  '18_25': '18-25',
  '26-35': '26-35',
  '26a35': '26-35',
  '26_35': '26-35',
  '36-50': '36-50',
  '36a50': '36-50',
  '36_50': '36-50',
  '50+': '50+',
  '50mais': '50+',
}

export function normalizeGroupAge(value: unknown): Normalized<GroupAge> {
  const raw = trimToNull(value)
  if (raw === null) return { value: null, fallback: false }
  const mapped = GROUP_AGE_MAP[raw.toLowerCase()]
  if (mapped) return { value: mapped, fallback: false }
  return { value: null, original: raw, fallback: true }
}

const CONTACT_TYPE_MAP: Record<string, ContactType> = {
  volunteer: 'volunteer',
  voluntario: 'volunteer',
  voluntário: 'volunteer',
  vol: 'volunteer',
  beneficiary: 'beneficiary',
  beneficiario: 'beneficiary',
  beneficiário: 'beneficiary',
  ben: 'beneficiary',
  partner: 'partner',
  parceiro: 'partner',
  par: 'partner',
  other: 'other',
  outro: 'other',
}

export function normalizeContactType(value: unknown): Normalized<ContactType> {
  const raw = trimToNull(value)
  if (raw === null) return { value: null, fallback: false }
  const mapped = CONTACT_TYPE_MAP[raw.toLowerCase()]
  if (mapped) return { value: mapped, fallback: false }
  return { value: null, original: raw, fallback: true }
}

export function normalizeUserStatus(value: unknown): Normalized<UserStatus> {
  const raw = trimToNull(value)
  if (raw === null) return { value: 'active', fallback: false }
  const key = raw.toLowerCase()
  if (key === 'active' || key === 'ativo') return { value: 'active', fallback: false }
  if (key === 'inactive' || key === 'inativo') return { value: 'inactive', fallback: false }
  if (key === 'suspended' || key === 'suspenso') return { value: 'suspended', fallback: false }
  return { value: 'inactive', original: raw, fallback: true }
}

/** pending_registrations.status: unknown → 'pending' + fallback. */
export function normalizePendingStatus(value: unknown): Normalized<PendingStatus> {
  const raw = trimToNull(value)
  if (raw === null) return { value: 'pending', fallback: false }
  const key = raw.toLowerCase()
  if (key === 'pending' || key === 'approved' || key === 'rejected') {
    return { value: key as PendingStatus, fallback: false }
  }
  return { value: 'pending', original: raw, fallback: true }
}

// ---------------------------------------------------------------------------
// reference / format validators
// ---------------------------------------------------------------------------

export function normalizeCountryCode(value: unknown): string | null {
  const raw = trimToNull(value)
  if (raw === null) return null
  const code = raw.toUpperCase()
  return /^[A-Z]{2}$/.test(code) ? code : null
}

/** IANA timezone probe — same technique as administration settings.schema (Intl). */
export function isValidTimezone(value: string | null): boolean {
  if (!value) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** ip_address VARCHAR(45): strict IPv4 or compressed/expanded IPv6; anything else → null. */
export function isValidIp(value: string | null): boolean {
  if (!value || value.length > 45) return false
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
  const m4 = ipv4.exec(value)
  if (m4)
    return m4.slice(1, 5).every((octet) => Number(octet) <= 255 && String(Number(octet)) === octet)
  if (!/^[0-9a-fA-F:]+$/.test(value) || !value.includes(':')) return false
  const validGroups = (parts: string[]): boolean => parts.every((p) => /^[0-9a-fA-F]{1,4}$/.test(p))
  const compression = value.indexOf('::')
  if (compression !== -1) {
    // exactly one '::' compression; each side (possibly empty) is colon-separated groups
    if (value.indexOf('::', compression + 1) !== -1) return false
    const left = value.slice(0, compression)
    const right = value.slice(compression + 2)
    const l = left === '' ? [] : left.split(':')
    const r = right === '' ? [] : right.split(':')
    if (!validGroups(l) || !validGroups(r)) return false
    return l.length + r.length <= 7
  }
  const parts = value.split(':')
  return parts.length === 8 && validGroups(parts)
}

// ---------------------------------------------------------------------------
// arrays (mediaContacted / social / socialInfo / participants)
// ---------------------------------------------------------------------------

/** Array of strings → trimmed/lowercased, non-empty, de-duplicated, capped at 100. */
export function normalizeMediaList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const media = trimToNull(item, 100)?.toLowerCase()
    if (media && !out.includes(media)) out.push(media)
  }
  return out
}

export interface SocialEntry {
  platform: string
  handle: string | null
}

export function normalizeSocialEntries(social: unknown, socialInfo: unknown): SocialEntry[] {
  if (Array.isArray(socialInfo) && socialInfo.length > 0) {
    const entries: SocialEntry[] = []
    for (const item of socialInfo) {
      if (typeof item !== 'object' || item === null) continue
      const obj = item as { platform?: unknown; handle?: unknown }
      const platform = trimToNull(obj.platform, 100)?.toLowerCase()
      if (!platform) continue
      const handle = trimToNull(obj.handle, 255)
      if (!entries.some((e) => e.platform === platform)) entries.push({ platform, handle })
    }
    return entries
  }
  if (Array.isArray(social)) {
    const entries: SocialEntry[] = []
    for (const item of social) {
      const platform = trimToNull(item, 100)?.toLowerCase()
      if (platform && !entries.some((e) => e.platform === platform)) {
        entries.push({ platform, handle: null })
      }
    }
    return entries
  }
  return []
}

// ---------------------------------------------------------------------------
// settings_generic
// ---------------------------------------------------------------------------

export interface NormalizedSetting {
  id: string
  value: unknown
  type: SettingType
  inferred: boolean
}

export function normalizeGenericSetting(raw: {
  id: string
  key?: unknown
  value?: unknown
  type?: unknown
}): NormalizedSetting | null {
  const key = (trimToNull(raw.key) ?? trimToNull(raw.id))?.toLowerCase()
  if (!key) return null
  const explicit = trimToNull(raw.type)?.toLowerCase()
  let type: SettingType
  let value: unknown = raw.value
  let inferred = false
  if (explicit && (SETTING_TYPES as readonly string[]).includes(explicit)) {
    type = explicit as SettingType
  } else {
    inferred = true
    if (typeof value === 'boolean') type = 'boolean'
    else if (typeof value === 'number') type = Number.isFinite(value) ? 'number' : 'string'
    else if (typeof value === 'string') type = 'string'
    else if (value !== null && typeof value === 'object') type = 'json'
    else type = 'string'
  }
  // Coerce declared-type mismatches toward the column contract (json column, typed reads).
  if (type === 'number') {
    const n = typeof value === 'string' ? Number(value) : value
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      type = 'string'
      value = String(raw.value ?? '')
    } else value = n
  }
  if (type === 'boolean') {
    if (typeof value === 'string') {
      const v = value.toLowerCase()
      value = v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : value
    }
    if (typeof value !== 'boolean') {
      type = 'string'
      value = String(raw.value ?? '')
    }
  }
  if (type === 'string' && typeof value !== 'string') value = String(value ?? '')
  if (type === 'json' && (value === null || value === undefined)) value = {}
  return { id: key.slice(0, 100), value, type, inferred }
}
