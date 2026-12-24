import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AVATAR_URL_PREFIX, type AvatarExt, storedAvatarName } from './avatar-policy'
import { logger } from '@/lib/logger'

export {
  AVATAR_ACCEPT,
  AVATAR_MAX_BYTES,
  AVATAR_SERVE_PREFIX,
  AVATAR_URL_PREFIX,
  avatarDisplaySrc,
  isStoredAvatarUrl,
  sniffImageMagic,
  storedAvatarName,
  type AvatarExt,
} from './avatar-policy'

/**
 * Runtime upload storage. Deliberately OUTSIDE public/: `next start` serves public/
 * from a boot-time snapshot, so files written there after startup 404 in production.
 * Files are served by the authenticated /api/avatars/[name] route handler instead.
 *
 * The turbopackIgnore comments opt out of Turbopack's static fs tracing: these paths
 * are RUNTIME-ONLY (never import/bundle targets), and without the opt-out the build
 * warns that the whole project (incl. public/) gets traced into the server output.
 */
export function avatarDir(): string {
  return path.resolve(
    /* turbopackIgnore: true */ process.cwd(),
    process.env.AVATAR_UPLOAD_DIR ?? 'storage/avatars'
  )
}

/** Pre-fix uploads landed under public/ (boot-snapshot 404 bug) — read/cleanup fallback. */
export function legacyAvatarDir(): string {
  return path.resolve(process.cwd(), 'public/uploads/avatars')
}

/**
 * Persist validated bytes under a fresh random name (no user-controlled filename ever
 * reaches the filesystem). Returns the public URL path to store in users.image.
 */
export async function storeAvatar(bytes: Uint8Array, ext: AvatarExt): Promise<string> {
  const dir = avatarDir()
  await mkdir(dir, { recursive: true })
  const name = `${randomUUID()}.${ext}`
  await writeFile(path.join(/* turbopackIgnore: true */ dir, name), bytes, { flag: 'wx' })
  return `${AVATAR_URL_PREFIX}/${name}`
}

/**
 * Best-effort cleanup of a file THIS module stored. Foreign/Google URLs and any
 * non-canonical path are ignored (the isStoredAvatarUrl guard is what keeps an edited
 * users.image value from turning into an arbitrary-delete primitive).
 */
export async function deleteStoredAvatar(url: string | null | undefined): Promise<void> {
  const name = storedAvatarName(url)
  if (!name) return
  for (const dir of [avatarDir(), legacyAvatarDir()]) {
    try {
      await unlink(path.join(/* turbopackIgnore: true */ dir, name))
    } catch (error) {
      // Missing file = already cleaned; anything else must not break the user flow.
      if ((error as { code?: string }).code !== 'ENOENT') {
        logger.warn('[profile] avatar cleanup failed:', (error as { code?: string }).code)
      }
    }
  }
}
