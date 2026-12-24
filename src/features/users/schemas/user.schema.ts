import { z } from 'zod'
import { csvToArrayOrNull, dateOnlyToIso, emptyToNull, emptyToUndefined } from '@/lib/zod-helpers'
import { socialFormEntriesSchema } from '@/lib/social'
import {
  CONTACT_TYPE_VALUES,
  GENDER_VALUES,
  GROUP_AGE_VALUES,
} from '@/features/registration/schemas/registration.schema'

export const USER_STATUS_VALUES = ['active', 'inactive', 'suspended'] as const
export type UserStatusValue = (typeof USER_STATUS_VALUES)[number]

/** '' → NULL, value trimmed; undefined passes through (absent). */
function nullableText(max: number) {
  return z.preprocess(
    (v) => emptyToNull(v),
    z
      .string({ error: 'Invalid value' })
      .trim()
      .max(max, `Maximum ${max} characters`)
      .nullable()
      .optional()
  )
}

function nullableEnum<T extends readonly [string, ...string[]]>(values: T, message: string) {
  return z.preprocess(
    (v) => emptyToNull(v),
    z.enum(values, { error: message }).nullable().optional()
  )
}

function nullableGuid(message: string) {
  return z.preprocess((v) => emptyToNull(v), z.guid(message).nullable().optional())
}

export const createUserSchema = z.object({
  full_name: z
    .string({ error: 'Full name is required' })
    .trim()
    .min(1, 'Full name is required')
    .max(255, 'Maximum 255 characters'),
  email: z
    .string({ error: 'Invalid email address' })
    .trim()
    .toLowerCase()
    .pipe(z.string().email('Invalid email address').max(320, 'Maximum 320 characters')),
  followed_by_id: nullableGuid('Invalid follower user'),
  country_id: nullableGuid('Invalid country'),
  local_hour: nullableText(100),
  media_contacted: z.preprocess(
    (v) => csvToArrayOrNull(v),
    z.array(z.string()).nullable().optional()
  ),
  /** [] clears all entries; undefined keeps current (patch semantics on edit). */
  social: socialFormEntriesSchema.optional(),
  first_activity_date: z.preprocess(
    (v) => emptyToNull(dateOnlyToIso(v)),
    z.iso.datetime('Invalid date').nullable().optional()
  ),
  contacted_by_id: nullableGuid('Invalid contact user'),
  gender: nullableEnum(GENDER_VALUES, 'Invalid gender'),
  group_age: nullableEnum(GROUP_AGE_VALUES, 'Invalid age group'),
  occupation: nullableText(255),
  contact_type: nullableEnum(CONTACT_TYPE_VALUES, 'Invalid contact type'),
  role_id: z.guid('Role is required'),
  status: nullableEnum(USER_STATUS_VALUES, 'Invalid status'),
})

/** Normalized create output (repo CreateUserInput-compatible; nulls = unset fields). */
export type CreateUserFormInput = z.infer<typeof createUserSchema>

/**
 * Update = partial create + id. undefined keeps the current value; explicit null clears
 * (only for nullable columns — the service rejects null on role_id/status/full_name/email
 * with a friendly VALIDATION_ERROR before the repository is reached).
 */
export const updateUserSchema = createUserSchema.partial().extend({
  id: z.guid('Invalid user id'),
})

export type UpdateUserFormInput = z.infer<typeof updateUserSchema>

export const deleteUserSchema = z.object({
  id: z.guid('Invalid user id'),
})

export const userFiltersSchema = z.object({
  status: z.preprocess(
    (v) => emptyToUndefined(v),
    z.enum(USER_STATUS_VALUES, { error: 'Invalid status' }).optional()
  ),
  role_id: z.preprocess((v) => emptyToUndefined(v), z.guid().optional()),
  country_id: z.preprocess((v) => emptyToUndefined(v), z.guid().optional()),
  search: z.preprocess((v) => emptyToUndefined(v), z.string().trim().max(200).optional()),
  created_after: z.preprocess(
    (v) => emptyToUndefined(dateOnlyToIso(v)),
    z.iso.datetime().optional()
  ),
  created_before: z.preprocess(
    (v) => emptyToUndefined(dateOnlyToIso(v)),
    z.iso.datetime().optional()
  ),
  contact_type: z.preprocess(
    (v) => emptyToUndefined(v),
    z.enum(CONTACT_TYPE_VALUES, { error: 'Invalid contact type' }).optional()
  ),
  gender: z.preprocess(
    (v) => emptyToUndefined(v),
    z.enum(GENDER_VALUES, { error: 'Invalid gender' }).optional()
  ),
  group_age: z.preprocess(
    (v) => emptyToUndefined(v),
    z.enum(GROUP_AGE_VALUES, { error: 'Invalid age group' }).optional()
  ),
})

export type UserFiltersInput = z.infer<typeof userFiltersSchema>

/** Pagination params from the client (cursor = opaque base64url id, limit 1..100). */
export const paginationSchema = z.object({
  cursor: z.preprocess((v) => emptyToUndefined(v), z.string().min(1).max(64).optional()),
  limit: z.coerce
    .number({ error: 'Limit must be a number' })
    .int('Limit must be an integer')
    .min(1, 'Limit must be positive')
    .max(100, 'Limit cannot exceed 100')
    .optional(),
})

export const userExportSchema = userFiltersSchema.extend({
  activity_from: z.preprocess(
    (v) => emptyToUndefined(dateOnlyToIso(v)),
    z.iso.datetime().optional()
  ),
  activity_to: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
})

export type UserExportParams = z.infer<typeof userExportSchema>

/** Options bundle for the form (server components fetch these once per request). */
export interface UserFormOptions {
  roles: Array<{ id: string; name: string }>
  countries: Array<{ id: string; name: string; code: string }>
  collaborators: Array<{ id: string; full_name: string }>
  /** ACTIVE catalog names — the multi-select options ('' list = hide the field). */
  socialNetworks: string[]
}
