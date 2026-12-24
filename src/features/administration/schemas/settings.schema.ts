import { z } from 'zod'
import type { GenericSettingType } from '@/types/settings'

/** '' → NULL, value trimmed; undefined passes through (absent = keep current). */
function nullableText(max: number) {
  return z.preprocess(
    (v: unknown) => {
      if (typeof v !== 'string') return v
      const trimmed = v.trim()
      return trimmed === '' ? null : trimmed
    },
    z
      .string({ error: 'Invalid value' })
      .trim()
      .max(max, `Maximum ${max} characters`)
      .nullable()
      .optional()
  )
}

/** HTML forms submit booleans as 'true'/'false' strings; API callers may send real booleans. */
const isActiveField = z.preprocess(
  (v) => {
    if (v === '' || v === undefined) return undefined
    if (v === 'true') return true
    if (v === 'false') return false
    return v
  },
  z.boolean({ error: 'Invalid flag' }).optional()
)

// ---------------------------------------------------------------------------
// settings_generic (key-value)
// ---------------------------------------------------------------------------

const settingKeyField = z.preprocess(
  (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
  z
    .string({ error: 'Key is required' })
    .min(1, 'Key is required')
    .max(100, 'Maximum 100 characters')
)

export const SETTING_TYPES = ['string', 'number', 'boolean', 'json'] as const

const settingTypeField = z.enum(SETTING_TYPES, 'Invalid type')

/** True when `raw` satisfies the declared type's textual format. */
export function isValidValueForType(type: GenericSettingType, raw: string): boolean {
  switch (type) {
    case 'string':
      return true
    case 'number':
      return Number.isFinite(Number(raw))
    case 'boolean':
      return raw === 'true' || raw === 'false'
    case 'json':
      try {
        JSON.parse(raw)
        return true
      } catch {
        return false
      }
  }
}

const VALUE_MESSAGES: Record<GenericSettingType, string> = {
  string: 'Invalid value',
  number: 'Value must be a number',
  boolean: 'Value must be true or false',
  json: 'Value must be valid JSON',
}

/** Parse a schema-validated (isValidValueForType) raw string into the stored value. */
export function coerceSettingValue(type: GenericSettingType, raw: string): unknown {
  switch (type) {
    case 'string':
      return raw
    case 'number':
      return Number(raw)
    case 'boolean':
      return raw === 'true'
    case 'json':
      return JSON.parse(raw)
  }
}

/**
 * Create AND edit share this shape: settings_generic.id is the natural key the admin
 * types, so "upsert" is the honest verb (repository does INSERT … ODKU). The value is
 * validated against `type` at the object level (path 'value').
 */
export const upsertGenericSettingSchema = z
  .object({
    id: settingKeyField,
    type: settingTypeField,
    value: z
      .string({ error: 'Value is required' })
      .max(65535, 'Value is too large')
      .refine((v) => v.length > 0, 'Value is required'),
    description: nullableText(255),
  })
  .superRefine((data, ctx) => {
    if (!isValidValueForType(data.type, data.value)) {
      ctx.addIssue({ code: 'custom', message: VALUE_MESSAGES[data.type], path: ['value'] })
    }
  })

export type UpsertGenericSettingFormInput = z.infer<typeof upsertGenericSettingSchema>

export const deleteGenericSettingSchema = z.object({
  id: settingKeyField,
})

// ---------------------------------------------------------------------------
// settings_countries (CRUD)
// ---------------------------------------------------------------------------

const countryNameField = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, 'Name is required')
  .max(150, 'Maximum 150 characters')

const countryCodeField = z.preprocess(
  (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
  z
    .string({ error: 'Country code must be 2 characters' })
    .length(2, 'Country code must be 2 characters')
)

/** IANA timezone names only (intl-iana-time-zone is absent in zod 4.6 — Intl probe). */
const timezoneField = z
  .string({ error: 'Timezone is required' })
  .trim()
  .min(1, 'Timezone is required')
  .max(100, 'Maximum 100 characters')
  .refine((v) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v })
      return true
    } catch {
      return false
    }
  }, 'Invalid timezone')

export const createCountrySchema = z.object({
  name: countryNameField,
  code: countryCodeField,
  timezone: timezoneField,
  is_active: isActiveField,
})

export type CreateCountryFormInput = z.infer<typeof createCountrySchema>

/** Edit = create fields + id (all fields required — the form always submits the full row). */
export const updateCountrySchema = z.object({
  id: z.guid('Invalid country id'),
  name: countryNameField,
  code: countryCodeField,
  timezone: timezoneField,
  is_active: isActiveField,
})

export type UpdateCountryFormInput = z.infer<typeof updateCountrySchema>

export const deleteCountrySchema = z.object({
  id: z.guid('Invalid country id'),
})

// ---------------------------------------------------------------------------
// settings_social_networks (APPEND-ONLY catalog: create + activation toggle.
// NO delete and NO rename schemas exist by design — historical user_social
// rows snapshot the platform name and must keep their meaning forever.)
// ---------------------------------------------------------------------------

const socialNetworkNameField = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, 'Name is required')
  .max(100, 'Maximum 100 characters')

export const createSocialNetworkSchema = z.object({
  name: socialNetworkNameField,
  is_active: isActiveField,
})

export type CreateSocialNetworkFormInput = z.infer<typeof createSocialNetworkSchema>

export const setSocialNetworkActiveSchema = z.object({
  id: z.guid('Invalid social network id'),
  is_active: z.boolean({ error: 'Invalid flag' }),
})

export type SetSocialNetworkActiveFormInput = z.infer<typeof setSocialNetworkActiveSchema>

// ---------------------------------------------------------------------------
// role_permissions (Admin-only full replacement)
// ---------------------------------------------------------------------------

export const setRolePermissionsSchema = z.object({
  role_id: z.guid('Invalid role id'),
  permission_ids: z
    .array(z.guid('Invalid permission id'), { error: 'Invalid permission list' })
    .max(100, 'Too many permissions')
    .transform((ids) => [...new Set(ids)]),
})

export type SetRolePermissionsFormInput = z.infer<typeof setRolePermissionsSchema>
