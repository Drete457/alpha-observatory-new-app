import { z } from 'zod'
import { dateOnlyToIso, emptyToNull, emptyToUndefined } from '@/lib/zod-helpers'

/** 'YYYY-MM-DDTHH:mm' (datetime-local) → seconds-completable ISO; passthrough otherwise. */
function normalizeDateTimeInput(value: unknown): unknown {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    return `${value}:00.000Z`
  }
  return dateOnlyToIso(value)
}

export const createReceptionEntrySchema = z
  .object({
    entry_date: z.preprocess(normalizeDateTimeInput, z.iso.datetime('Invalid date')),
    user_id: z.preprocess((v) => emptyToUndefined(v), z.guid('Invalid user').optional()),
    visitor_name: z.preprocess(
      (v) => emptyToUndefined(v),
      z.string({ error: 'Invalid visitor name' }).trim().max(255).optional()
    ),
    purpose: z.preprocess(
      (v) => emptyToNull(v),
      z.string({ error: 'Invalid purpose' }).trim().max(255).nullable().optional()
    ),
    notes: z.preprocess(
      (v) => emptyToNull(v),
      z.string({ error: 'Invalid notes' }).trim().max(5000).nullable().optional()
    ),
  })
  .refine((data) => data.user_id || data.visitor_name, {
    message: 'Either user or visitor name is required',
    path: ['visitor_name'],
  })

export type CreateReceptionEntryFormInput = z.infer<typeof createReceptionEntrySchema>

export const receptionDetailSchema = z.object({
  id: z.guid('Invalid reception entry id'),
})

export const receptionFiltersSchema = z.object({
  date_from: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
  date_to: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
  user_id: z.preprocess((v) => emptyToUndefined(v), z.guid().optional()),
  search: z.preprocess((v) => emptyToUndefined(v), z.string().trim().max(200).optional()),
})

export type ReceptionFiltersInput = z.infer<typeof receptionFiltersSchema>

/** Pagination params (cursor = opaque base64url date-keyset, limit 1..100; see header). */
export const paginationSchema = z.object({
  cursor: z.preprocess((v) => emptyToUndefined(v), z.string().min(1).max(128).optional()),
  limit: z.coerce
    .number({ error: 'Limit must be a number' })
    .int('Limit must be an integer')
    .min(1, 'Limit must be positive')
    .max(100, 'Limit cannot exceed 100')
    .optional(),
})

/** Options bundle for the quick entry form / table filter (server-fetched once). */
export interface ReceptionFormOptions {
  users: Array<{ id: string; full_name: string }>
}
