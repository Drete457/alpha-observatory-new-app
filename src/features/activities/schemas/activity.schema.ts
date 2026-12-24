import { z } from 'zod'
import { dateOnlyToIso, emptyToNull, emptyToUndefined } from '@/lib/zod-helpers'

/** Pagination params (cursor = opaque base64url keyset, limit 1..100). */
export const paginationSchema = z.object({
  cursor: z.preprocess((v) => emptyToUndefined(v), z.string().min(1).max(128).optional()),
  limit: z.coerce
    .number({ error: 'Limit must be a number' })
    .int('Limit must be an integer')
    .min(1, 'Limit must be positive')
    .max(100, 'Limit cannot exceed 100')
    .optional(),
})

export const createActivitySchema = z.object({
  activity_type_id: z.guid('Activity type is required'),
  activity_date: z.preprocess((v) => dateOnlyToIso(v), z.iso.datetime('Invalid date')),
  title: z
    .string({ error: 'Title is required' })
    .trim()
    .min(1, 'Title is required')
    .max(255, 'Maximum 255 characters'),
  notes: z.preprocess(
    (v) => emptyToNull(v),
    z
      .string({ error: 'Invalid notes' })
      .trim()
      .max(5000, 'Maximum 5000 characters')
      .nullable()
      .optional()
  ),
})

export type CreateActivityFormInput = z.infer<typeof createActivitySchema>

/**
 * Update = partial create + id (contract literal). The edit form submits every field,
 * so clearing flows as notes: null; undefined keeps the current value for API callers.
 */
export const updateActivitySchema = createActivitySchema.partial().extend({
  id: z.guid('Invalid activity id'),
})

export type UpdateActivityFormInput = z.infer<typeof updateActivitySchema>

export const deleteActivitySchema = z.object({
  id: z.guid('Invalid activity id'),
})

export const activityFiltersSchema = z.object({
  activity_type_id: z.preprocess((v) => emptyToUndefined(v), z.guid().optional()),
  date_from: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
  date_to: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
  search: z.preprocess((v) => emptyToUndefined(v), z.string().trim().max(200).optional()),
})

export type ActivityFiltersInput = z.infer<typeof activityFiltersSchema>

/** Options bundle for the activity form/list filter (server-fetched once per request). */
export interface ActivityFormOptions {
  activityTypes: Array<{ id: string; name: string }>
  users: Array<{ id: string; full_name: string }>
}

export const addParticipantSchema = z.object({
  activity_id: z.guid('Invalid activity id'),
  user_id: z.guid('Invalid user id'),
  attended_at: z.preprocess(
    (v) => emptyToNull(dateOnlyToIso(v)),
    z.iso.datetime().nullable().optional()
  ),
  notes: z.preprocess(
    (v) => emptyToNull(v),
    z
      .string({ error: 'Invalid notes' })
      .trim()
      .max(2000, 'Maximum 2000 characters')
      .nullable()
      .optional()
  ),
})

export type AddParticipantFormInput = z.infer<typeof addParticipantSchema>

/** Removal is keyed by the unique (activity_id, user_id) pair — no participant id needed. */
export const removeParticipantSchema = z.object({
  activity_id: z.guid('Invalid activity id'),
  user_id: z.guid('Invalid user id'),
})
