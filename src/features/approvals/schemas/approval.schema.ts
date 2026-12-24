import { z } from 'zod'
import { emptyToUndefined } from '@/lib/zod-helpers'

export { paginationSchema } from '@/features/users/schemas/user.schema'

export const approveRegistrationSchema = z.object({
  id: z.guid('Invalid registration id'),
  review_notes: z.preprocess(
    (v) => emptyToUndefined(v),
    z
      .string()
      .trim()
      .min(1, 'Notes cannot be blank')
      .max(1000, 'Maximum 1000 characters')
      .optional()
  ),
})

export type ApproveRegistrationInput = z.infer<typeof approveRegistrationSchema>

export const rejectRegistrationSchema = z.object({
  id: z.guid('Invalid registration id'),
  review_notes: z
    .string({ error: 'Rejection reason is required' })
    .trim()
    .min(1, 'Rejection reason is required')
    .max(1000, 'Maximum 1000 characters'),
})

export type RejectRegistrationInput = z.infer<typeof rejectRegistrationSchema>

export const pendingFiltersSchema = z.object({
  search: z.preprocess((v) => emptyToUndefined(v), z.string().trim().max(200).optional()),
})

export type PendingFiltersInput = z.infer<typeof pendingFiltersSchema>
export type PendingFilters = PendingFiltersInput
