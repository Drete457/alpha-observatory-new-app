import { describe, expect, it } from 'vitest'
import { profileUpdateSchema } from '@/features/profile/schemas/profile.schema'
import {
  AVATAR_MAX_BYTES,
  avatarDisplaySrc,
  isStoredAvatarUrl,
  sniffImageMagic,
  storedAvatarName,
} from '@/features/profile/lib/avatar-policy'

function firstIssuePath(result: {
  success: false
  error: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }> }
}) {
  return result.error.issues[0]?.path.map(String).join('.')
}

describe('profileUpdateSchema — editable field set (DoD bullet 1)', () => {
  it('accepts the minimal payload and normalizes strings', () => {
    const parsed = profileUpdateSchema.safeParse({ full_name: '  Ana Silva  ' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.full_name).toBe('Ana Silva')
  })

  it('normalizes empty optional fields to NULL (clear semantics)', () => {
    const parsed = profileUpdateSchema.safeParse({
      full_name: 'Ana',
      country_id: '',
      local_hour: '',
      occupation: '',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.country_id).toBeNull()
      expect(parsed.data.local_hour).toBeNull()
      expect(parsed.data.occupation).toBeNull()
    }
  })

  it('splits media_contacted CSV and maps full ISO / date-only to ISO', () => {
    const parsed = profileUpdateSchema.safeParse({
      full_name: 'Ana',
      media_contacted: ' instagram , tiktok ,',
      first_activity_date: '2026-03-05',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.media_contacted).toEqual(['instagram', 'tiktok'])
      expect(parsed.data.first_activity_date).toBe('2026-03-05T00:00:00.000Z')
    }
  })

  it('rejects blank full_name and over-long values with the right field', () => {
    const blank = profileUpdateSchema.safeParse({ full_name: '   ' })
    expect(blank.success).toBe(false)
    if (!blank.success) expect(firstIssuePath(blank)).toBe('full_name')

    const long = profileUpdateSchema.safeParse({ full_name: 'x'.repeat(256) })
    expect(long.success).toBe(false)

    const badEnum = profileUpdateSchema.safeParse({ full_name: 'Ana', gender: 'nope' })
    expect(badEnum.success).toBe(false)
    if (!badEnum.success) expect(firstIssuePath(badEnum)).toBe('gender')

    const badGuid = profileUpdateSchema.safeParse({ full_name: 'Ana', country_id: 'zzz' })
    expect(badGuid.success).toBe(false)
    if (!badGuid.success) expect(firstIssuePath(badGuid)).toBe('country_id')
  })
})

describe('profileUpdateSchema — strictObject rejects privileged keys (DoD bullet 2)', () => {
  for (const key of ['role_id', 'status', 'email', 'followed_by_id', 'contacted_by_id'] as const) {
    it(`rejects tampered payload containing ${key}`, () => {
      const parsed = profileUpdateSchema.safeParse({
        full_name: 'Ana',
        [key]: key === 'status' ? 'suspended' : '10000000-0000-4000-8000-000000000001',
      })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        // Zod 4 reports strict violations as an unrecognized_keys issue naming the key
        // (message/keys carry it; the object path itself stays empty at root).
        expect(JSON.stringify(parsed.error.issues)).toContain(key)
      }
    })
  }
})

describe('sniffImageMagic — type validation on payload bytes (DoD bullet 3)', () => {
  it('accepts real PNG / GIF / WebP / JPEG signatures', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    expect(sniffImageMagic(png)).toEqual({ ext: 'png', mime: 'image/png' })

    const gif = new Uint8Array([...Buffer.from('GIF89a'), 0x01])
    expect(sniffImageMagic(gif)?.ext).toBe('gif')

    const webp = new Uint8Array([
      ...Buffer.from('RIFF'),
      0x00,
      0x00,
      0x00,
      0x00,
      ...Buffer.from('WEBPVP01'),
    ])
    expect(sniffImageMagic(webp)?.ext).toBe('webp')

    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    expect(sniffImageMagic(jpeg)).toEqual({ ext: 'jpg', mime: 'image/jpeg' })
  })

  it('rejects HTML/SVG/script payloads even when size is valid', () => {
    const svg = new Uint8Array(Buffer.from('<svg onload="alert(1)"></svg>'))
    expect(sniffImageMagic(svg)).toBeNull()

    const html = new Uint8Array(Buffer.from('<!doctype html><script>alert(1)</script>'))
    expect(sniffImageMagic(html)).toBeNull()

    expect(sniffImageMagic(new Uint8Array([]))).toBeNull()
    // Truncated PNG prefix (7 of 8 magic bytes) must not pass.
    expect(sniffImageMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]))).toBeNull()
  })
})

describe('isStoredAvatarUrl — deletion guard (never deletes foreign files)', () => {
  const uuid = '3f2504e0-4f89-41d3-9a0c-4fff12345678'
  it('accepts only the canonical upload shape', () => {
    expect(isStoredAvatarUrl(`/uploads/avatars/${uuid}.png`)).toBe(true)
    expect(isStoredAvatarUrl(`/uploads/avatars/${uuid}.webp`)).toBe(true)
  })

  it('rejects Google OAuth URLs, traversal, wrong exts and nullish values', () => {
    expect(isStoredAvatarUrl('https://lh3.googleusercontent.com/a/ACg8k-thumbnail')).toBe(false)
    expect(isStoredAvatarUrl(`/uploads/avatars/../../server.ts`)).toBe(false)
    expect(isStoredAvatarUrl(`/uploads/avatars/${uuid}.svg`)).toBe(false)
    expect(isStoredAvatarUrl(`/uploads/avatars/not-a-uuid.png`)).toBe(false)
    expect(isStoredAvatarUrl(null)).toBe(false)
    expect(isStoredAvatarUrl(undefined)).toBe(false)
    expect(isStoredAvatarUrl('')).toBe(false)
  })

  it('cap is 2 MB ("small avatar images" — decisions.md non-goals)', () => {
    expect(AVATAR_MAX_BYTES).toBe(2 * 1024 * 1024)
  })
})

describe('avatarDisplaySrc — stored uploads render via the runtime route (public/ 404 bug)', () => {
  const uuid = '3f2504e0-4f89-41d3-9a0c-4fff12345678'
  it('maps canonical stored URLs to /api/avatars/<name>', () => {
    expect(avatarDisplaySrc(`/uploads/avatars/${uuid}.png`)).toBe(`/api/avatars/${uuid}.png`)
    expect(storedAvatarName(`/uploads/avatars/${uuid}.webp`)).toBe(`${uuid}.webp`)
  })

  it('passes OAuth URLs through and normalizes nullish to null', () => {
    const google = 'https://lh3.googleusercontent.com/a/ACg8k-thumbnail'
    expect(avatarDisplaySrc(google)).toBe(google)
    expect(avatarDisplaySrc(null)).toBeNull()
    expect(avatarDisplaySrc(undefined)).toBeNull()
  })

  it('never maps non-canonical values (traversal / wrong ext) to the route', () => {
    expect(avatarDisplaySrc('/uploads/avatars/../../secret.png')).toBe(
      '/uploads/avatars/../../secret.png'
    )
    expect(storedAvatarName(`/uploads/avatars/${uuid}.svg`)).toBeNull()
    expect(storedAvatarName(`/api/avatars/${uuid}.png`)).toBeNull()
  })
})
