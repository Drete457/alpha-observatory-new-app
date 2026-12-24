/**
 * Conventions follow the users/activity module schemas:
 *  - Zod 4 `z.guid()` for referenced ids; `emptyToNull` for clearable text (''),
 *    `emptyToUndefined` for filter fields.
 *  - is_active arrives from a checkbox/select as 'true' | 'false' | '' (create default
 *    true) — coerced leniently, undefined = "leave unchanged" on update.
 */
import { z } from 'zod'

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

export const createActivityTypeSchema = z.object({
  name: z
    .string({ error: 'Name is required' })
    .trim()
    .min(1, 'Name is required')
    .max(150, 'Maximum 150 characters'),
  description: nullableText(1000),
  is_active: isActiveField,
})

export type CreateActivityTypeFormInput = z.infer<typeof createActivityTypeSchema>

/** Edit = partial create + id. name stays required when PRESENT (unique column). */
export const updateActivityTypeSchema = z.object({
  id: z.guid('Invalid activity type id'),
  name: z
    .string({ error: 'Name is required' })
    .trim()
    .min(1, 'Name is required')
    .max(150, 'Maximum 150 characters')
    .optional(),
  description: nullableText(1000),
  is_active: isActiveField,
})

export type UpdateActivityTypeFormInput = z.infer<typeof updateActivityTypeSchema>

export const deleteActivityTypeSchema = z.object({
  id: z.guid('Invalid activity type id'),
})

/** Select lists render both states; the admin table only needs the active/all flag. */
export const activityTypeListSchema = z.object({
  include_inactive: isActiveField,
})
