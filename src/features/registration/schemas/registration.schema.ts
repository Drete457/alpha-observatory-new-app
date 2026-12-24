import { z } from 'zod'
import { emptyToUndefined } from '@/lib/zod-helpers'
import { socialFormEntriesSchema } from '@/lib/social'
import type { SocialFormEntry } from '@/types/social'
import { logger } from '@/lib/logger'

export const GENDER_VALUES = ['male', 'female', 'other', 'prefer_not_to_say'] as const
export const GROUP_AGE_VALUES = ['18-25', '26-35', '36-50', '50+'] as const
export const CONTACT_TYPE_VALUES = ['volunteer', 'beneficiary', 'partner', 'other'] as const

export type GenderValue = (typeof GENDER_VALUES)[number]
export type GroupAgeValue = (typeof GROUP_AGE_VALUES)[number]
export type ContactTypeValue = (typeof CONTACT_TYPE_VALUES)[number]

const GENDER_MAP: Record<string, GenderValue> = {
  male: 'male',
  m: 'male',
  female: 'female',
  f: 'female',
  other: 'other',
  o: 'other',
  prefer_not_to_say: 'prefer_not_to_say',
  pns: 'prefer_not_to_say',
}

const GROUP_AGE_MAP: Record<string, GroupAgeValue> = {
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

const CONTACT_TYPE_MAP: Record<string, ContactTypeValue> = {
  volunteer: 'volunteer',
  vol: 'volunteer',
  voluntário: 'volunteer',
  beneficiary: 'beneficiary',
  ben: 'beneficiary',
  beneficiário: 'beneficiary',
  partner: 'partner',
  par: 'partner',
  parceiro: 'partner',
  other: 'other',
  outro: 'other',
}

function legacyEnum<T extends string>(field: string, map: Record<string, T>) {
  return z.preprocess(
    (value) => {
      if (value === null || value === undefined) return undefined
      const raw = String(value).trim().toLowerCase()
      if (raw === '') return undefined
      if (raw in map) return map[raw]
      logger.warn(`[registration] unknown ${field} value normalized to null`, { value: raw })
      return null
    },
    z.enum(Object.values(map) as [T, ...T[]]).nullish()
  )
}

export const submitRegistrationSchema = z.object({
  full_name: z
    .string({ error: 'Full name is required' })
    .trim()
    .min(1, 'Full name is required')
    .max(255),
  email: z
    .string({ error: 'Invalid email address' })
    .trim()
    .toLowerCase()
    .pipe(z.string().email('Invalid email address').max(320)),
  followed_by_id: z.preprocess(emptyToUndefined, z.guid().optional()),
  country_id: z.preprocess(emptyToUndefined, z.guid().optional()),
  local_hour: z.preprocess(emptyToUndefined, z.string().trim().max(100).optional()),
  // Contract form is string[]; a plain string (comma-separated, the browser-friendly
  // shape) is accepted and split — normalization to array|undefined happens HERE so the
  // client zodResolver and the server share one schema (rule 7: single source of truth).
  media_contacted: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .transform((value) => {
      const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
      const cleaned = items.map((item) => item.trim()).filter((item) => item.length > 0)
      return cleaned.length > 0 ? cleaned : undefined
    }),
  first_activity_date: z.preprocess(emptyToUndefined, z.iso.datetime().optional()),
  contacted_by_id: z.preprocess(emptyToUndefined, z.guid().optional()),
  // Social networks: blank handles are silently dropped, duplicate platforms
  // collapse (shared schema — same rules on client resolver and server).
  social: socialFormEntriesSchema.optional(),
  gender: legacyEnum('gender', GENDER_MAP),
  group_age: legacyEnum('group_age', GROUP_AGE_MAP),
  occupation: z.preprocess(emptyToUndefined, z.string().trim().max(255).optional()),
  contact_type: legacyEnum('contact_type', CONTACT_TYPE_MAP),
  // SECURITY: role_id is intentionally NOT accepted from the public form. Role grants
  // are an ADMIN decision made in the approvals module; a public payload could otherwise
  // propose the Admin role for itself. approveRegistration always resolves Read (or a
  // NULL legacy proposal) server-side — this field must never re-enter the schema.
  turnstileToken: z
    .string({ error: 'Please complete the security check' })
    .min(1, 'Please complete the security check'),
})

export type SubmitRegistrationInput = z.infer<typeof submitRegistrationSchema>

/**
 * Client resolver mirror: IDENTICAL fields/normalizations (single source: the schema
 * above), but the Turnstile token and honeypot are optional — the widget fills the token
 * asynchronously after mount, and the SERVER always enforces min(1) + siteverify. This is
 * what the RHF zodResolver consumes; it can never weaken validation (rule: server is the
 * source of truth).
 */
export const registrationFormClientSchema = submitRegistrationSchema.extend({
  turnstileToken: z.string().optional(),
  website: z.string().optional(),
})

/**
 * Public "contacted by" picker query (GET /api/registration/collaborators).
 * Anonymous endpoint: strict caps — short search term, small pages, opaque cursor
 * (invalid cursors degrade to the first page in resolvePagination, never throw).
 */
export const collaboratorSearchSchema = z.object({
  q: z.preprocess(emptyToUndefined, z.string().trim().max(100).optional()),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
})

export type CollaboratorSearchInput = z.infer<typeof collaboratorSearchSchema>

export interface RegistrationFormValues {
  full_name: string
  email: string
  local_hour: string
  occupation: string
  gender: GenderValue | ''
  group_age: GroupAgeValue | ''
  contact_type: ContactTypeValue | ''
  /** Comma-separated list in the UI; the schema splits it into string[]. */
  media_contacted: string
  /** UUID of the picked collaborator ('' = none); server re-checks it is ACTIVE. */
  contacted_by_id: string
  /** Selected networks + handles; entries with blank handles are NOT saved. */
  social: SocialFormEntry[]
  website: string
  /** Hidden field; set by the Turnstile widget callback. */
  turnstileToken: string
}
