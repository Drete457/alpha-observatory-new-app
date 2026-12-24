export const AVATAR_MAX_BYTES = 2 * 1024 * 1024

/**
 * Canonical URL prefix for stored avatars (the shape persisted in users.image).
 * Served by the authenticated route handler at /api/avatars/[name] — NOT by the
 * static public/ handler: `next start` snapshots public/ at boot, so files written
 * at runtime 404 until a restart (the "upload succeeds but image never appears" bug).
 */
export const AVATAR_URL_PREFIX = '/uploads/avatars'

/** Route prefix of the runtime avatar handler (same-origin; covered by CSP img-src 'self'). */
export const AVATAR_SERVE_PREFIX = '/api/avatars'

/** Canonical stored-name shape: uuid v4-ish + sniffed extension. Single source of truth. */
export const AVATAR_NAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/

export type AvatarExt = 'png' | 'jpg' | 'gif' | 'webp'

/** accept= hint for the file input (UX filter; magic bytes are the real gate). */
export const AVATAR_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp'

const EXT_MIME: Record<AvatarExt, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false
  return signature.every((byte, i) => bytes[offset + i] === byte)
}

/**
 * Magic-byte image sniff (the ONLY accepted proof of image type). Returns the canonical
 * extension + MIME, or null for anything else (HTML, SVG — no magic signature here — zip,
 * polyglot EXIF payloads claiming another type, ...).
 */
export function sniffImageMagic(bytes: Uint8Array): { ext: AvatarExt; mime: string } | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: 'png', mime: EXT_MIME.png }
  }
  // JPEG: FF D8 FF
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { ext: 'jpg', mime: EXT_MIME.jpg }
  }
  // GIF: "GIF87a" / "GIF89a"
  if (
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { ext: 'gif', mime: EXT_MIME.gif }
  }
  // WebP: "RIFF" ???? "WEBP"
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { ext: 'webp', mime: EXT_MIME.webp }
  }
  return null
}

/**
 * Extract the canonical file name from a URL THIS module produced
 * ("/uploads/avatars/<uuid>.<ext>"). Returns null for anything else — the guard that
 * keeps an edited users.image value from turning into an arbitrary read/delete primitive.
 */
export function storedAvatarName(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(`${AVATAR_URL_PREFIX}/`)) return null
  const name = url.slice(AVATAR_URL_PREFIX.length + 1)
  return AVATAR_NAME_RE.test(name) ? name : null
}

/** True for URLs this module produced ("/uploads/avatars/<uuid>.<ext>") — deletion guard. */
export function isStoredAvatarUrl(url: string | null | undefined): url is string {
  return storedAvatarName(url) !== null
}

/**
 * Map a stored users.image value to the URL actually rendered in <img src>.
 * Stored uploads → runtime route handler; legacy /uploads/… URLs and absolute
 * OAuth URLs pass through unchanged.
 */
export function avatarDisplaySrc(image: string | null | undefined): string | null {
  const name = storedAvatarName(image)
  return name ? `${AVATAR_SERVE_PREFIX}/${name}` : (image ?? null)
}
