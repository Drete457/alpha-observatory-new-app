import { z } from 'zod'
import { dateOnlyToIso, emptyToUndefined } from '@/lib/zod-helpers'

/** Contract AuditLogFilters — every filter optional; blanks never reach the SQL layer. */
export const auditLogFiltersSchema = z.object({
  action: z.preprocess(
    (v) => emptyToUndefined(v),
    z
      .enum([
        'create',
        'update',
        'delete',
        'approve',
        'reject',
        'login',
        'logout',
        'export',
        'import',
      ])
      .optional()
  ),
  user_id: z.preprocess((v) => emptyToUndefined(v), z.guid().optional()),
  entity_type: z.preprocess((v) => emptyToUndefined(v), z.string().trim().max(100).optional()),
  date_from: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
  date_to: z.preprocess((v) => emptyToUndefined(dateOnlyToIso(v)), z.iso.datetime().optional()),
})

export type AuditLogFiltersInput = z.infer<typeof auditLogFiltersSchema>

/** Payload detail lookup (dialog); guid → NOT_FOUND is a legal answer. */
export const auditLogDetailSchema = z.object({
  id: z.guid('Invalid audit log id'),
})

/** Pagination params (cursor = opaque base64url occurred_at-keyset, limit 1..100). */
export const paginationSchema = z.object({
  cursor: z.preprocess((v) => emptyToUndefined(v), z.string().min(1).max(128).optional()),
  limit: z.coerce
    .number({ error: 'Limit must be a number' })
    .int('Limit must be an integer')
    .min(1, 'Limit must be positive')
    .max(100, 'Limit cannot exceed 100')
    .optional(),
})
