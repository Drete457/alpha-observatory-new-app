/**
 * Runtime avatar serving. Uploads live OUTSIDE public/ because `next start` snapshots
 * public/ at boot — files written afterwards 404 until a restart. This route reads the
 * current storage directory per request, so an upload is visible immediately.
 *
 * Security: the proxy matcher excludes /api, so this route enforces its own auth —
 * an ACTIVE session is required (avatars appear in the shell + admin online list).
 * The [name] segment is validated against the canonical uuid.ext pattern BEFORE any
 * filesystem access (no traversal, no arbitrary file reads); Content-Type comes from
 * the whitelisted extension, never from the file or the request.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { connection } from 'next/server'
import { NextResponse } from 'next/server'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { avatarDir, legacyAvatarDir } from '@/features/profile/lib/avatar'
import { AVATAR_NAME_RE } from '@/features/profile/lib/avatar-policy'

// Blocking dynamic route (cacheComponents): session read + per-request file IO.
export const instant = false

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ name: string }> }
): Promise<Response> {
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    return new NextResponse(null, { status: 401 })
  }

  const { name } = await params
  if (!AVATAR_NAME_RE.test(name)) {
    return new NextResponse(null, { status: 404 })
  }
  const ext = name.slice(name.lastIndexOf('.') + 1)

  // Primary runtime dir first; legacy public/uploads location as a read-only fallback
  // (pre-fix uploads keep working; new uploads never land there).
  for (const dir of [avatarDir(), legacyAvatarDir()]) {
    try {
      const bytes = await readFile(path.join(dir, name))
      return new NextResponse(new Uint8Array(bytes) as unknown as BodyInit, {
        status: 200,
        headers: {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          // Names are immutable (fresh uuid per upload) → safe to cache privately.
          'Cache-Control': 'private, max-age=3600',
        },
      })
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') {
        return new NextResponse(null, { status: 500 })
      }
    }
  }
  return new NextResponse(null, { status: 404 })
}
