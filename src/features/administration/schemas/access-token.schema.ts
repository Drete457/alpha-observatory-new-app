import { z } from 'zod'

/** Maximum token lifetime (days) — hard product cap, enforced server-side. */
export const MAX_TOKEN_TTL_DAYS = 7
export const DEFAULT_TOKEN_TTL_DAYS = 7
/** Expired rows are hard-deleted this many days AFTER expires_at (lazy purge). */
export const TOKEN_PURGE_GRACE_DAYS = 3

/**
 * Generate form: name + optional description + lifetime in days (1..7).
 * The token VALUE is never client input — the server generates it.
 */
export const generateAccessTokenSchema = z.object({
  name: z
    .string({ error: 'Name is required' })
    .trim()
    .min(1, 'Name is required')
    .max(100, 'Maximum 100 characters'),
  description: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(255, 'Maximum 255 characters').nullable().optional()
  ),
  ttl_days: z.coerce
    .number({ error: 'Validity must be a number of days' })
    .int('Validity must be a whole number of days')
    .min(1, 'Minimum validity is 1 day')
    .max(MAX_TOKEN_TTL_DAYS, `Maximum validity is ${MAX_TOKEN_TTL_DAYS} days`),
})

export type GenerateAccessTokenInput = z.infer<typeof generateAccessTokenSchema>

export const deleteAccessTokenSchema = z.object({
  id: z.guid('Invalid token id'),
})

export type DeleteAccessTokenInput = z.infer<typeof deleteAccessTokenSchema>
