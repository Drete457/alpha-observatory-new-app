import { z } from 'zod'
import { dateOnlyToIso, emptyToNull, csvToArrayOrNull } from '@/lib/zod-helpers'
import { socialFormEntriesSchema } from '@/lib/social'
import {
  CONTACT_TYPE_VALUES,
  GENDER_VALUES,
  GROUP_AGE_VALUES,
} from '@/features/registration/schemas/registration.schema'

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

export const profileUpdateSchema = z.strictObject({
  full_name: z
    .string({ error: 'Full name is required' })
    .trim()
    .min(1, 'Full name is required')
    .max(255, 'Maximum 255 characters'),
  country_id: nullableGuid('Invalid country'),
  local_hour: nullableText(100),
  media_contacted: z.preprocess(
    (v) => csvToArrayOrNull(v),
    z.array(z.string()).nullable().optional()
  ),
  first_activity_date: z.preprocess(
    (v) => emptyToNull(dateOnlyToIso(v)),
    z.iso.datetime('Invalid date').nullable().optional()
  ),
  gender: nullableEnum(GENDER_VALUES, 'Invalid gender'),
  group_age: nullableEnum(GROUP_AGE_VALUES, 'Invalid age group'),
  occupation: nullableText(255),
  contact_type: nullableEnum(CONTACT_TYPE_VALUES, 'Invalid contact type'),
  /** [] clears all entries; undefined keeps current. Same shared rules as users. */
  social: socialFormEntriesSchema.optional(),
})

export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>

/** Option bundle (server components fetch once per request; profile is narrower than users). */
export interface ProfileFormOptions {
  countries: Array<{ id: string; name: string; code: string }>
  /** ACTIVE catalog names — the multi-select options ('' list = hide the field). */
  socialNetworks: string[]
}
