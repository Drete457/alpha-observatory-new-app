import { describe, expect, it } from 'vitest'
import { normalizeSocialEntries, socialEntriesSchema, socialFormEntriesSchema } from '@/lib/social'
import { updateUserSchema } from '@/features/users/schemas/user.schema'
import {
  createSocialNetworkSchema,
  setSocialNetworkActiveSchema,
} from '@/features/administration/schemas/settings.schema'

describe('socialEntriesSchema (shared registration/users normalization)', () => {
  it('drops selections with blank handles silently (product rule: not saved, not an error)', () => {
    const parsed = socialEntriesSchema.safeParse([
      { platform: 'Telegram', handle: '  @ana  ' },
      { platform: 'WhatsApp', handle: '   ' },
      { platform: 'TikTok', handle: '' },
    ])
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data).toEqual([{ platform: 'Telegram', handle: '@ana' }])
  })

  it('collapses duplicate platforms — last non-blank handle wins', () => {
    const parsed = socialEntriesSchema.parse([
      { platform: 'Telegram', handle: 'first' },
      { platform: 'Telegram', handle: 'second' },
      { platform: 'Telegram', handle: '  ' }, // blank duplicate does NOT erase the stored one
    ])
    expect(parsed).toEqual([{ platform: 'Telegram', handle: 'second' }])
  })

  it('trims platform + handle; rejects oversized values and lists', () => {
    expect(socialEntriesSchema.parse([{ platform: '  Telegram ', handle: ' x ' }])).toEqual([
      { platform: 'Telegram', handle: 'x' },
    ])
    expect(socialEntriesSchema.safeParse([{ platform: '', handle: 'x' }]).success).toBe(false)
    expect(
      socialEntriesSchema.safeParse([{ platform: 'a'.repeat(101), handle: 'x' }]).success
    ).toBe(false)
    expect(
      socialEntriesSchema.safeParse([{ platform: 'Telegram', handle: 'a'.repeat(256) }]).success
    ).toBe(false)
    expect(
      socialEntriesSchema.safeParse(
        Array.from({ length: 31 }, (_, i) => ({ platform: `Net${i}`, handle: 'x' }))
      ).success
    ).toBe(false)
  })

  it('form preprocess: undefined stays absent (patch), null/"" → explicit clear', () => {
    // .optional() semantics live at the OBJECT level (zod preprocess always runs);
    // absent keys never reach the preprocess — mirror the real schema usage.
    const absent = updateUserSchema.safeParse({ id: '50000000-0000-4000-8000-000000000001' })
    expect(absent.success).toBe(true)
    if (absent.success) expect(absent.data.social).toBeUndefined()
    // Direct parse(undefined) hits the array schema (preprocess passes it through);
    // only null/'' map to the explicit-clear [] shape.
    expect(socialFormEntriesSchema.safeParse(undefined).success).toBe(false)
    expect(socialFormEntriesSchema.parse(null)).toEqual([])
    expect(socialFormEntriesSchema.parse('')).toEqual([])
    expect(socialFormEntriesSchema.parse([{ platform: 'Telegram', handle: 'x' }])).toEqual([
      { platform: 'Telegram', handle: 'x' },
    ])
  })

  it('normalizeSocialEntries mirrors the schema rules for client-side use', () => {
    expect(
      normalizeSocialEntries([
        { platform: 'Telegram', handle: ' x ' },
        { platform: 'WhatsApp', handle: '' },
      ])
    ).toEqual([{ platform: 'Telegram', handle: 'x' }])
    expect(normalizeSocialEntries([{ platform: 'a'.repeat(101), handle: 'x' }])).toEqual([])
  })
})

describe('social network catalog schemas (admin, append-only)', () => {
  it('create: trims name, caps at 100, coerces is_active strings', () => {
    expect(createSocialNetworkSchema.parse({ name: '  Xpto  ' })).toEqual({
      name: 'Xpto',
      is_active: undefined,
    })
    expect(createSocialNetworkSchema.parse({ name: 'Xpto', is_active: 'false' })).toEqual({
      name: 'Xpto',
      is_active: false,
    })
    expect(createSocialNetworkSchema.safeParse({ name: '' }).success).toBe(false)
    expect(createSocialNetworkSchema.safeParse({ name: 'a'.repeat(101) }).success).toBe(false)
  })

  it('toggle: guid id + real boolean only (no rename/delete schema exists)', () => {
    const id = '50000000-0000-4000-8000-000000000001'
    expect(setSocialNetworkActiveSchema.parse({ id, is_active: false })).toEqual({
      id,
      is_active: false,
    })
    expect(setSocialNetworkActiveSchema.safeParse({ id, is_active: 'false' }).success).toBe(false)
    expect(setSocialNetworkActiveSchema.safeParse({ id: 'nope', is_active: true }).success).toBe(
      false
    )
  })
})
