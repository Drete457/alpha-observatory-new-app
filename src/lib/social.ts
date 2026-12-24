import { z } from 'zod'
import type { SocialEntry, SocialFormEntry } from '@/types/social'

/**
 * Single source of truth for social-entry validation, shared by the public
 * registration schema, the users create/edit schemas and the client resolvers.
 *
 * Product rules:
 *  - a selected network with a BLANK handle is silently dropped (never saved,
 *    never a validation error);
 *  - duplicate platforms collapse (last non-blank handle wins);
 *  - platform names are trimmed snapshots of the catalog name (≤100 chars,
 *    the user_social.platform column width); handles ≤255 (column width).
 */
export const socialEntrySchema = z.object({
  platform: z
    .string({ error: 'Invalid social network' })
    .trim()
    .min(1, 'Invalid social network')
    .max(100),
  handle: z.string().trim().max(255),
})

export const socialEntriesSchema = z
  .array(socialEntrySchema, { error: 'Invalid social networks list' })
  .max(30, 'Too many social networks')
  .transform((entries) => {
    const byPlatform = new Map<string, SocialEntry>()
    for (const entry of entries) {
      const handle = entry.handle.trim()
      if (handle === '') continue // blank handle → selection is not saved
      byPlatform.set(entry.platform, { platform: entry.platform, handle })
    }
    return [...byPlatform.values()]
  })

/**
 * Form-field preprocess: undefined stays absent (patch semantics — keep current),
 * null/'' → [] (explicit clear), arrays pass through to socialEntriesSchema.
 */
export function socialFormPreprocess(value: unknown): unknown {
  if (value === undefined) return undefined
  if (value === null || value === '') return []
  return value
}

export const socialFormEntriesSchema = z.preprocess(socialFormPreprocess, socialEntriesSchema)

/** Normalize raw form entries with the SAME rules the schemas apply (client helper). */
export function normalizeSocialEntries(entries: SocialFormEntry[]): SocialEntry[] {
  const parsed = socialEntriesSchema.safeParse(entries)
  return parsed.success ? parsed.data : []
}
