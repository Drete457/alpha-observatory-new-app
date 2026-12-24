import { headers } from 'next/headers'
import { ErrorCode, type ActionResult } from '@/types/api'
import { PermissionDeniedError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { userRepository, type UserUpdatePatch } from '@/server/repositories/user.repository'
import { toUserDtos } from '@/features/users/services/user.service'
import type { UserDTO } from '@/types/user'
import { profileUpdateSchema, type ProfileFormOptions } from '../schemas/profile.schema'
import { AVATAR_MAX_BYTES, deleteStoredAvatar, sniffImageMagic, storeAvatar } from '../lib/avatar'
import { logger } from '@/lib/logger'

function fail(code: ErrorCode, message: string, field?: string): ActionResult<never> {
  return { success: false, error: { code, message, ...(field ? { field } : {}) } }
}

const UNAUTHORIZED = () => fail(ErrorCode.UNAUTHORIZED, 'You must be logged in')
const FORBIDDEN = (message = 'You do not have permission to manage your profile') =>
  fail(ErrorCode.FORBIDDEN, message)
const RATE_LIMITED = () =>
  fail(ErrorCode.RATE_LIMIT_EXCEEDED, 'Too many requests. Please slow down.')

const internalError = (op: string, error: unknown): ActionResult<never> => {
  logger.error(`Unexpected error in profile.${op}:`, error)
  return fail(ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred')
}

function zodIssue(error: {
  issues: ReadonlyArray<{ message: string; path: ReadonlyArray<PropertyKey> }>
}): ActionResult<never> {
  const first = error.issues[0]
  return fail(
    ErrorCode.VALIDATION_ERROR,
    first?.message ?? 'Invalid input data',
    first ? first.path.map(String).join('.') : undefined
  )
}

/** Fresh active session holding profile.self, or a ready-to-return failure. */
async function requireProfileSelf(): Promise<
  { ok: true; session: ResolvedSession } | { ok: false; result: ActionResult<never> }
> {
  const session = await resolvePermissions({ requireActive: true })
  if (!session) return { ok: false, result: UNAUTHORIZED() }
  if (!session.permissions.includes('profile.self')) return { ok: false, result: FORBIDDEN() }
  return { ok: true, session }
}

function rateLimit(session: ResolvedSession, bucket: string): Promise<boolean> {
  return rateLimitService.checkLimit(
    `profile:${bucket}:${session.userId}`,
    SERVER_ACTION_RATE_LIMIT.max,
    SERVER_ACTION_RATE_LIMIT.windowMs
  )
}

// ---------------------------------------------------------------------------
// Read path
// ---------------------------------------------------------------------------

/** Own record as the full UserDTO (detail card + edit pre-fill). profile.self. */
export async function getMyProfile(): Promise<ActionResult<UserDTO>> {
  try {
    const gate = await requireProfileSelf()
    if (!gate.ok) return gate.result

    const user = await userRepository.findById(gate.session.userId)
    if (!user) {
      // Row vanished between the session read and this one (admin deleted it mid-request).
      return fail(ErrorCode.NOT_FOUND, 'Your account was not found')
    }
    const [dto] = await toUserDtos([user])
    return { success: true, data: dto! }
  } catch (error) {
    return internalError('getMyProfile', error)
  }
}

/** Countries + active social networks for the self-service form (no roles/collaborators). */
export async function getProfileFormOptions(): Promise<ActionResult<ProfileFormOptions>> {
  try {
    const gate = await requireProfileSelf()
    if (!gate.ok) return gate.result
    const { settingsRepository } = await import('@/server/repositories/settings.repository')
    const [countries, socialNetworks] = await Promise.all([
      userRepository.listActiveCountries(),
      settingsRepository.listActiveSocialNetworks(),
    ])
    return { success: true, data: { countries, socialNetworks: socialNetworks.map((n) => n.name) } }
  } catch (error) {
    return internalError('getProfileFormOptions', error)
  }
}

// ---------------------------------------------------------------------------
// Write paths
// ---------------------------------------------------------------------------

/**
 * "Sign out everywhere": increments users.session_version so
 * EVERY previously issued session cookie for this account fails the jwt-callback
 * version check — including the caller's own cookie (they must log in again).
 * profile.self; the target is always the fresh session (no IDOR).
 */
export async function revokeMySessions(): Promise<ActionResult<{ revoked: true }>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const gate = await requireProfileSelf()
    if (!gate.ok) return gate.result
    const { session } = gate
    if (!(await rateLimit(session, 'revoke-sessions'))) return RATE_LIMITED()

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const ok = await userRepository.bumpSessionVersion(session.userId, ctx)
    if (!ok) return fail(ErrorCode.NOT_FOUND, 'Your account was not found')
    return { success: true, data: { revoked: true } }
  } catch (error) {
    return internalError('revokeMySessions', error)
  }
}

export async function updateMyProfile(raw: unknown): Promise<ActionResult<UserDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const gate = await requireProfileSelf()
    if (!gate.ok) return gate.result
    const { session } = gate
    if (!(await rateLimit(session, 'update'))) return RATE_LIMITED()

    const parsed = profileUpdateSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    const existing = await userRepository.findById(session.userId)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Your account was not found')

    if (data.country_id) {
      const ok = await userRepository.countryExists(data.country_id)
      if (!ok) return fail(ErrorCode.VALIDATION_ERROR, 'Unknown country', 'country_id')
    }

    // Social guard: NEW platforms must be ACTIVE catalog names; platforms already
    // stored on the own row stay valid after deactivation (data is never lost).
    if (data.social?.length) {
      const { settingsRepository } = await import('@/server/repositories/settings.repository')
      const [active, stored] = await Promise.all([
        settingsRepository.listActiveSocialNetworks(),
        userRepository.listSocialForUsers([session.userId]),
      ])
      const allowed = new Set([...active.map((n) => n.name), ...stored.map((s) => s.platform)])
      if (data.social.some((entry) => !allowed.has(entry.platform))) {
        return fail(
          ErrorCode.VALIDATION_ERROR,
          'One of the selected social networks is not available',
          'social'
        )
      }
    }

    // Whitelisted patch — the keys below are ALL the schema can produce (strictObject),
    // mirroring how user.service builds its patch but with the self-editable subset.
    const patch: UserUpdatePatch = {}
    // Key-by-key copy (TS cannot correlate index-signature unions); functionally this is
    // the whitelist — every other users column, role_id/status included, is unreachable.
    if (data.full_name !== undefined) patch.full_name = data.full_name
    if (data.country_id !== undefined) patch.country_id = data.country_id
    if (data.local_hour !== undefined) patch.local_hour = data.local_hour
    if (data.media_contacted !== undefined) patch.media_contacted = data.media_contacted
    if (data.first_activity_date !== undefined) {
      patch.first_activity_date = data.first_activity_date
    }
    if (data.gender !== undefined) patch.gender = data.gender
    if (data.group_age !== undefined) patch.group_age = data.group_age
    if (data.occupation !== undefined) patch.occupation = data.occupation
    if (data.contact_type !== undefined) patch.contact_type = data.contact_type
    if (data.social !== undefined) patch.social = data.social

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const updated = await userRepository.update(session.userId, patch, ctx)
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'Your account was not found')
    const [dto] = await toUserDtos([updated])
    return { success: true, data: dto! }
  } catch (error) {
    if (error instanceof PermissionDeniedError) return FORBIDDEN(error.message)
    return internalError('updateMyProfile', error)
  }
}

export interface AvatarUpdateResult {
  image: string | null
}

export async function updateMyAvatar(raw: unknown): Promise<ActionResult<AvatarUpdateResult>> {
  try {
    const reqHeaders = await headers()
    const gate = await requireProfileSelf()
    if (!gate.ok) return gate.result
    const { session } = gate
    // Uploads get their own stricter bucket (multi-MB bodies are the expensive path).
    if (!(await rateLimitService.checkLimit(`profile:avatar:${session.userId}`, 20, 60_000))) {
      return RATE_LIMITED()
    }

    const file = raw instanceof File ? raw : null
    if (!file || file.size === 0) {
      return fail(ErrorCode.VALIDATION_ERROR, 'Choose an image file to upload', 'avatar')
    }
    if (file.size > AVATAR_MAX_BYTES) {
      return fail(
        ErrorCode.VALIDATION_ERROR,
        `Avatar exceeds the maximum size of ${Math.floor(AVATAR_MAX_BYTES / (1024 * 1024))} MB`,
        'avatar'
      )
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.byteLength > AVATAR_MAX_BYTES) {
      // Authoritative check on the ACTUAL payload (size hint can lie).
      return fail(
        ErrorCode.VALIDATION_ERROR,
        `Avatar exceeds the maximum size of ${Math.floor(AVATAR_MAX_BYTES / (1024 * 1024))} MB`,
        'avatar'
      )
    }
    const sniffed = sniffImageMagic(bytes)
    if (!sniffed) {
      return fail(
        ErrorCode.VALIDATION_ERROR,
        'Unsupported image type. Use PNG, JPEG, GIF or WebP.',
        'avatar'
      )
    }

    const existing = await userRepository.findById(session.userId)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Your account was not found')

    const url = await storeAvatar(bytes, sniffed.ext)
    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    let updated: Awaited<ReturnType<typeof userRepository.update>>
    try {
      updated = await userRepository.update(session.userId, { image: url }, ctx)
    } catch (error) {
      await deleteStoredAvatar(url) // never leave an orphan without a DB row
      if (error instanceof PermissionDeniedError) return FORBIDDEN(error.message)
      throw error
    }
    if (!updated) {
      await deleteStoredAvatar(url)
      return fail(ErrorCode.NOT_FOUND, 'Your account was not found')
    }

    await deleteStoredAvatar(existing.image) // previous upload (ours only)
    return { success: true, data: { image: updated.image } }
  } catch (error) {
    return internalError('updateMyAvatar', error)
  }
}

/**
 * Remove the avatar → users.image NULL (audited). Only deletes the file when the current
 * value is one we stored; Google OAuth URLs are cleared from the row, nothing on disk.
 */
export async function removeMyAvatar(): Promise<ActionResult<AvatarUpdateResult>> {
  try {
    const reqHeaders = await headers()
    const gate = await requireProfileSelf()
    if (!gate.ok) return gate.result
    const { session } = gate
    if (!(await rateLimit(session, 'avatar-remove'))) return RATE_LIMITED()

    const existing = await userRepository.findById(session.userId)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Your account was not found')
    if (existing.image === null) return { success: true, data: { image: null } }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const updated = await userRepository.update(session.userId, { image: null }, ctx)
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'Your account was not found')

    await deleteStoredAvatar(existing.image)
    return { success: true, data: { image: updated.image } }
  } catch (error) {
    return internalError('removeMyAvatar', error)
  }
}
