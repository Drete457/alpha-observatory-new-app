/**
 * RBAC keys (src/server/rbac/seed.ts): users.read (list/detail), users.write (create/
 * update, "includes activation"), users.delete (soft delete — Admin only in the seed
 * mapping), exports.csv (CSV endpoint, checked there).
 */
import { headers } from 'next/headers'
import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import { AlreadyExistsError, InvalidStateError, PermissionDeniedError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { roleRepository } from '@/server/repositories/role.repository'
import { settingsRepository } from '@/server/repositories/settings.repository'
import { userRepository, type UserUpdatePatch } from '@/server/repositories/user.repository'
import type { CreateUserInput, User, UserDTO, UserFilters } from '@/types/user'
import type { SocialEntry, UserSocialEntry } from '@/types/social'
import type {
  CreateUserFormInput,
  UpdateUserFormInput,
  UserFormOptions,
} from '../schemas/user.schema'
import {
  AVATAR_MAX_BYTES,
  deleteStoredAvatar,
  sniffImageMagic,
  storeAvatar,
} from '@/features/profile/lib/avatar'
import {
  createUserSchema,
  deleteUserSchema,
  updateUserSchema,
  userFiltersSchema,
  paginationSchema,
} from '../schemas/user.schema'
import { logger } from '@/lib/logger'

// ---------------------------------------------------------------------------
// Shared plumbing (plain helpers — no thrown control flow across boundaries)
// ---------------------------------------------------------------------------

async function currentSession(): Promise<ResolvedSession | null> {
  return resolvePermissions({ requireActive: true })
}

function fail(code: ErrorCode, message: string, field?: string): ActionResult<never> {
  return { success: false, error: { code, message, ...(field ? { field } : {}) } }
}

const UNAUTHORIZED = () => fail(ErrorCode.UNAUTHORIZED, 'You must be logged in')
const FORBIDDEN = (message = 'You do not have permission to perform this action') =>
  fail(ErrorCode.FORBIDDEN, message)
const RATE_LIMITED = () =>
  fail(ErrorCode.RATE_LIMIT_EXCEEDED, 'Too many requests. Please slow down.')
const internalError = (op: string, error: unknown): ActionResult<never> => {
  logger.error(`Unexpected error in users.${op}:`, error)
  return fail(ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred')
}

/** First Zod issue → VALIDATION_ERROR with the offending field (action pattern). */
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

/** Repository backstop errors → the same field-shaped results as the pre-checks. */
function mapKnownError(error: unknown): ActionResult<never> | null {
  if (error instanceof AlreadyExistsError) {
    return fail(ErrorCode.ALREADY_EXISTS, 'A user with this email already exists', 'email')
  }
  if (error instanceof InvalidStateError) {
    return fail(ErrorCode.INVALID_STATE, error.message)
  }
  if (error instanceof PermissionDeniedError) {
    return FORBIDDEN(error.message)
  }
  return null
}

function rateLimit(session: ResolvedSession, bucket: string): Promise<boolean> {
  return rateLimitService.checkLimit(
    `users:${bucket}:${session.userId}`,
    SERVER_ACTION_RATE_LIMIT.max,
    SERVER_ACTION_RATE_LIMIT.windowMs
  )
}

// ---------------------------------------------------------------------------
// Read path
// ---------------------------------------------------------------------------

export type ListUsersResult = PaginatedResponse<UserDTO>

export async function listUsers(
  rawFilters: unknown,
  rawPagination: unknown
): Promise<ActionResult<ListUsersResult>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.read')) return FORBIDDEN()

    const filtersParse = userFiltersSchema.safeParse(rawFilters ?? {})
    if (!filtersParse.success) return zodIssue(filtersParse.error)
    const paginationParse = paginationSchema.safeParse(rawPagination ?? {})
    if (!paginationParse.success) return zodIssue(paginationParse.error)

    const page = await userRepository.findAll(
      filtersParse.data as UserFilters,
      paginationParse.data
    )
    const dtos = await toUserDtos(page.data)
    return { success: true, data: { ...page, data: dtos } }
  } catch (error) {
    return internalError('listUsers', error)
  }
}

export async function toUserDtos(rows: User[]): Promise<UserDTO[]> {
  const roleIds = [...new Set(rows.map((r) => r.role_id))]
  const refIds = [
    ...new Set(
      rows
        .flatMap((r) => [r.followed_by_id, r.contacted_by_id])
        .filter((v): v is string => Boolean(v))
    ),
  ]
  const countryIds = [
    ...new Set(rows.map((r) => r.country_id).filter((v): v is string => Boolean(v))),
  ]

  const [roleRows, userRows, countryRows, socialRows] = await Promise.all([
    userRepository.findRolesByIds(roleIds),
    userRepository.findUsersByIds(refIds),
    userRepository.findCountriesByIds(countryIds),
    userRepository.listSocialForUsers(rows.map((r) => r.id)),
  ])
  const roleById = new Map(roleRows.map((r) => [r.id, r]))
  const userById = new Map(userRows.map((u) => [u.id, u]))
  const countryById = new Map(countryRows.map((c) => [c.id, c]))
  const socialByUser = new Map<string, UserSocialEntry[]>()
  for (const row of socialRows) {
    const list = socialByUser.get(row.user_id) ?? []
    list.push({ id: row.id, platform: row.platform, handle: row.handle })
    socialByUser.set(row.user_id, list)
  }

  return rows.map((u) => ({
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    image: u.image,
    followed_by: u.followed_by_id ? (userById.get(u.followed_by_id) ?? null) : null,
    country: u.country_id ? (countryById.get(u.country_id) ?? null) : null,
    local_hour: u.local_hour,
    media_contacted: (u.media_contacted ?? []).map((media_type, i) => ({
      id: `${u.id}-media-${i}`,
      media_type,
    })),
    social: socialByUser.get(u.id) ?? [],
    first_activity_date: u.first_activity_date ? u.first_activity_date.toISOString() : null,
    contacted_by: u.contacted_by_id ? (userById.get(u.contacted_by_id) ?? null) : null,
    gender: u.gender,
    group_age: u.group_age,
    occupation: u.occupation,
    contact_type: u.contact_type,
    // role_id is NOT NULL + FK → always resolvable; id-as-name is a defensive fallback.
    role: roleById.get(u.role_id) ?? { id: u.role_id, name: u.role_id },
    status: u.status,
    created_at: u.created_at.toISOString(),
    updated_at: u.updated_at.toISOString(),
  }))
}

/** Detail read (edit page pre-fill + collaborator card). users.read. */
export async function getUserDetail(id: string): Promise<ActionResult<UserDTO>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.read')) return FORBIDDEN()

    const user = await userRepository.findById(id)
    if (!user) return fail(ErrorCode.NOT_FOUND, 'User not found')
    const [dto] = await toUserDtos([user])
    return { success: true, data: dto! }
  } catch (error) {
    return internalError('getUserDetail', error)
  }
}

/** Form/page options: roles, active countries, collaborator picker (first ≤100). */
export async function getUserFormOptions(): Promise<ActionResult<UserFormOptions>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.read')) return FORBIDDEN()

    const [roles, countries, collaboratorsPage, socialNetworks] = await Promise.all([
      roleRepository.listRolesWithPermissions(),
      userRepository.listActiveCountries(),
      userRepository.findAll({}, { limit: 100 }),
      settingsRepository.listActiveSocialNetworks(),
    ])
    return {
      success: true,
      data: {
        roles: roles.map((r) => ({ id: r.id, name: r.name })),
        countries,
        collaborators: collaboratorsPage.data.map((u) => ({
          id: u.id,
          full_name: u.full_name,
        })),
        socialNetworks: socialNetworks.map((n) => n.name),
      },
    }
  } catch (error) {
    return internalError('getUserFormOptions', error)
  }
}

// ---------------------------------------------------------------------------
// Write path
// ---------------------------------------------------------------------------

/** Create (users.write). Pre-checks → audited repo create → DTO back. */
export async function createUser(raw: unknown): Promise<ActionResult<UserDTO>> {
  try {
    // headers() FIRST (Next 16 requirement under cacheComponents): dynamic IO must
    // precede the first cached read, or the action render throws.
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'create'))) return RATE_LIMITED()

    const parsed = createUserSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    const refError = await validateReferences(data, undefined)
    if (refError) return refError

    const socialError = await validateSocialEntries(data.social, [])
    if (socialError) return socialError

    // SECURITY: users.write alone must never grant a role with
    // permissions the actor does not hold (Editor → Admin escalation).
    const grantError = await guardRoleGrant(session, data.role_id)
    if (grantError) return grantError

    const emailDup = await userRepository.findByEmail(data.email)
    if (emailDup) {
      return fail(ErrorCode.ALREADY_EXISTS, 'A user with this email already exists', 'email')
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const created = await userRepository.create(toRepoCreate(data), ctx)
    const [dto] = await toUserDtos([created])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('createUser', error)
  }
}

/**
 * Update (users.write — the seed maps activation here: 'Create and edit users
 * (includes activation)'). Guards beyond the schema:
 *  - required columns can never be cleared (full_name/email/role_id/status → null);
 *  - self-reference rejected for followed_by_id/contacted_by_id;
 *  - email uniqueness against OTHER rows;
 *  - last-active-admin protection (see guardLastActiveAdmin).
 */
export async function updateUser(raw: unknown): Promise<ActionResult<UserDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'update'))) return RATE_LIMITED()

    const parsed = updateUserSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    const existing = await userRepository.findById(data.id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'User not found')

    for (const key of ['full_name', 'email', 'role_id', 'status'] as const) {
      if (data[key] === null) {
        return fail(ErrorCode.VALIDATION_ERROR, 'This field cannot be cleared', key)
      }
    }

    // SECURITY: nobody changes their OWN role/status through this
    // path — not even an Admin (self-elevation/session confusion; use another admin or
    // the CLI). Profile fields on the own row stay editable.
    if (
      data.id === session.userId &&
      ((data.role_id !== undefined && data.role_id !== existing.role_id) ||
        (data.status !== undefined && data.status !== existing.status))
    ) {
      return fail(
        ErrorCode.FORBIDDEN,
        'You cannot change your own role or status. Ask another administrator.'
      )
    }

    const refError = await validateReferences(data, data.id)
    if (refError) return refError

    // Stored platforms stay valid after deactivation (historical data is kept);
    // only NEW platforms must be active catalog names.
    if (data.social !== undefined) {
      const existingSocial = await userRepository.listSocialForUsers([data.id])
      const socialError = await validateSocialEntries(data.social, existingSocial)
      if (socialError) return socialError
    }

    if (data.role_id !== undefined && data.role_id !== existing.role_id) {
      const grantError = await guardRoleGrant(session, data.role_id)
      if (grantError) return grantError
    }

    if (data.email && data.email !== existing.email) {
      const dup = await userRepository.findByEmail(data.email)
      if (dup) {
        return fail(ErrorCode.ALREADY_EXISTS, 'A user with this email already exists', 'email')
      }
    }

    const patch: UserUpdatePatch & { id?: string } = { ...data }
    delete patch.id
    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    // TOCTOU: the last-admin guard runs INSIDE the mutation transaction with
    // SELECT … FOR UPDATE on the active-admin set — concurrent demotions serialize.
    const updated = await userRepository.updateGuarded(data.id, patch, ctx, async (tx) => {
      await guardLastActiveAdminTx(tx, existing, {
        role_id: data.role_id,
        status: data.status,
      })
    })
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'User not found')
    const [dto] = await toUserDtos([updated])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('updateUser', error)
  }
}

export async function deleteUser(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.delete')) return FORBIDDEN()
    if (!(await rateLimit(session, 'delete'))) return RATE_LIMITED()

    const parsed = deleteUserSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { id } = parsed.data

    if (id === session.userId) {
      return fail(ErrorCode.INVALID_STATE, 'You cannot delete your own account')
    }

    const existing = await userRepository.findById(id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'User not found')

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    // A soft delete removes the user from every active list: same in-transaction
    // last-admin guard (status 'inactive' models "stops counting as active").
    const deleted = await userRepository.softDeleteGuarded(id, session.userId, ctx, async (tx) => {
      await guardLastActiveAdminTx(tx, existing, { status: 'inactive' })
    })
    if (!deleted) return fail(ErrorCode.NOT_FOUND, 'User not found')
    return { success: true, data: { id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('deleteUser', error)
  }
}

// ---------------------------------------------------------------------------
// Managed avatar (photo) — users.write, mirrors profile.updateMyAvatar but the
// target id comes from the (Zod-validated) payload instead of the session.
// ---------------------------------------------------------------------------

export interface UserAvatarUpdateResult {
  image: string | null
}

/**
 * Upload/replace a managed user's photo (users.write). Same byte-level rules as the
 * self-service profile flow: size on the ACTUAL payload, type on magic signatures,
 * random stored filename, audited users.image patch, orphan cleanup on failure and
 * cleanup of the previous upload on success (foreign/OAuth URLs are never deleted).
 */
export async function updateUserAvatar(
  rawId: unknown,
  rawFile: unknown
): Promise<ActionResult<UserAvatarUpdateResult>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.write')) return FORBIDDEN()
    // Uploads get their own stricter bucket (multi-MB bodies are the expensive path).
    if (!(await rateLimitService.checkLimit(`users:avatar:${session.userId}`, 20, 60_000))) {
      return RATE_LIMITED()
    }

    const parsed = deleteUserSchema.safeParse({ id: rawId }) // { id: z.guid() }
    if (!parsed.success) return zodIssue(parsed.error)
    const { id } = parsed.data

    const file = rawFile instanceof File ? rawFile : null
    if (!file || file.size === 0) {
      return fail(ErrorCode.VALIDATION_ERROR, 'Choose an image file to upload', 'avatar')
    }
    const maxMb = Math.floor(AVATAR_MAX_BYTES / (1024 * 1024))
    if (file.size > AVATAR_MAX_BYTES) {
      return fail(
        ErrorCode.VALIDATION_ERROR,
        `Avatar exceeds the maximum size of ${maxMb} MB`,
        'avatar'
      )
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.byteLength > AVATAR_MAX_BYTES) {
      // Authoritative check on the ACTUAL payload (size hint can lie).
      return fail(
        ErrorCode.VALIDATION_ERROR,
        `Avatar exceeds the maximum size of ${maxMb} MB`,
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

    const existing = await userRepository.findById(id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'User not found')

    const url = await storeAvatar(bytes, sniffed.ext)
    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    let updated: Awaited<ReturnType<typeof userRepository.update>>
    try {
      updated = await userRepository.update(id, { image: url }, ctx)
    } catch (error) {
      await deleteStoredAvatar(url) // never leave an orphan without a DB row
      const mapped = mapKnownError(error)
      if (mapped) return mapped
      throw error
    }
    if (!updated) {
      await deleteStoredAvatar(url)
      return fail(ErrorCode.NOT_FOUND, 'User not found')
    }

    await deleteStoredAvatar(existing.image) // previous upload (ours only)
    return { success: true, data: { image: updated.image } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('updateUserAvatar', error)
  }
}

/**
 * Remove a managed user's photo → users.image NULL (audited, users.write). Only
 * deletes the file when the current value is one we stored; OAuth URLs are cleared
 * from the row, nothing on disk.
 */
export async function removeUserAvatar(
  rawId: unknown
): Promise<ActionResult<UserAvatarUpdateResult>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('users.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'avatar-remove'))) return RATE_LIMITED()

    const parsed = deleteUserSchema.safeParse({ id: rawId }) // { id: z.guid() }
    if (!parsed.success) return zodIssue(parsed.error)
    const { id } = parsed.data

    const existing = await userRepository.findById(id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'User not found')
    if (existing.image === null) return { success: true, data: { image: null } }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const updated = await userRepository.update(id, { image: null }, ctx)
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'User not found')

    await deleteStoredAvatar(existing.image)
    return { success: true, data: { image: updated.image } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('removeUserAvatar', error)
  }
}

// ---------------------------------------------------------------------------
// Internal guards
// ---------------------------------------------------------------------------

const ADMIN_ROLE_NAME = 'Admin'

/** FK existence + self-reference validation for the optional reference columns. */
async function validateReferences(
  data: Partial<CreateUserFormInput> | Partial<UpdateUserFormInput>,
  selfId: string | undefined
): Promise<ActionResult<never> | null> {
  if (selfId && data.followed_by_id === selfId) {
    return fail(ErrorCode.VALIDATION_ERROR, 'A user cannot follow themselves', 'followed_by_id')
  }
  if (selfId && data.contacted_by_id === selfId) {
    return fail(ErrorCode.VALIDATION_ERROR, 'A user cannot contact themselves', 'contacted_by_id')
  }
  if (data.role_id) {
    const role = await roleRepository.getRoleById(data.role_id)
    if (!role) return fail(ErrorCode.VALIDATION_ERROR, 'Unknown role', 'role_id')
  }
  if (data.country_id) {
    const ok = await userRepository.countryExists(data.country_id)
    if (!ok) return fail(ErrorCode.VALIDATION_ERROR, 'Unknown country', 'country_id')
  }
  for (const key of ['followed_by_id', 'contacted_by_id'] as const) {
    const refId = data[key]
    if (refId) {
      const ref = await userRepository.findById(refId)
      if (!ref) {
        return fail(ErrorCode.VALIDATION_ERROR, 'Unknown user reference', key)
      }
    }
  }
  return null
}

/**
 * Social platform guard. NEW platforms must be ACTIVE catalog names; platforms
 * the user ALREADY has stored stay valid even after deactivation (historical
 * data is never lost — product rule). Entries arrive normalized (non-blank
 * handles, deduped) from the shared social schema.
 */
async function validateSocialEntries(
  entries: SocialEntry[] | undefined,
  existing: UserSocialEntry[]
): Promise<ActionResult<never> | null> {
  if (!entries?.length) return null
  const active = await settingsRepository.listActiveSocialNetworks()
  const allowed = new Set([...active.map((n) => n.name), ...existing.map((e) => e.platform)])
  if (entries.some((entry) => !allowed.has(entry.platform))) {
    return fail(
      ErrorCode.VALIDATION_ERROR,
      'One of the selected social networks is not available',
      'social'
    )
  }
  return null
}

/**
 * SECURITY: a role may only be GRANTED when its permission set
 * is a subset of the actor's own fresh permissions. The Admin role id is a public
 * constant, so users.write alone must never be enough to mint/promote Admins.
 * Runs in the SERVICE (the trust boundary), for both create and update.
 */
async function guardRoleGrant(
  session: ResolvedSession,
  targetRoleId: string
): Promise<ActionResult<never> | null> {
  const targetPermissions = await roleRepository.getPermissionsByRoleId(targetRoleId)
  const actorPermissions = new Set(session.permissions)
  if (targetPermissions.every((key) => actorPermissions.has(key))) return null
  return FORBIDDEN('You cannot grant a role with permissions you do not hold')
}

/**
 * Last-active-admin guard, transaction-scoped. Runs inside the
 * SAME transaction as the mutation; lockActiveRoleHolderCount takes FOR UPDATE locks
 * on every active admin row, so two concurrent demotions of the only two admins
 * serialize and the loser sees the committed count and fails with INVALID_STATE.
 */
async function guardLastActiveAdminTx(
  tx: import('@/server/repositories/base.repository').DatabaseTransaction,
  existing: User,
  next: { role_id?: string | null; status?: string | null | undefined }
): Promise<void> {
  // Only an ACTIVE user counts toward the active-admin set; editing a non-active admin
  // (e.g. activation flows) can never shrink it, so the guard only fires for active ones.
  if (existing.status !== 'active') return
  const currentRole = await roleRepository.getRoleById(existing.role_id, tx)
  if (currentRole?.name !== ADMIN_ROLE_NAME) return

  const leavesRole = next.role_id !== undefined && next.role_id !== existing.role_id
  const losesActive = next.status !== undefined && next.status !== 'active'
  if (!leavesRole && !losesActive) return

  const activeAdmins = await userRepository.lockActiveRoleHolderCount(existing.role_id, tx)
  if (activeAdmins <= 1) {
    throw new InvalidStateError(
      'This is the last active administrator. Promote another admin before changing this account.'
    )
  }
}

/** Schema output → repository CreateUserInput (undefined stays absent → DB defaults). */
function toRepoCreate(data: CreateUserFormInput): CreateUserInput {
  return {
    full_name: data.full_name,
    email: data.email,
    role_id: data.role_id,
    ...(data.followed_by_id ? { followed_by_id: data.followed_by_id } : {}),
    ...(data.country_id ? { country_id: data.country_id } : {}),
    ...(data.local_hour ? { local_hour: data.local_hour } : {}),
    ...(data.media_contacted?.length ? { media_contacted: data.media_contacted } : {}),
    ...(data.social?.length ? { social: data.social } : {}),
    ...(data.first_activity_date ? { first_activity_date: data.first_activity_date } : {}),
    ...(data.contacted_by_id ? { contacted_by_id: data.contacted_by_id } : {}),
    ...(data.gender ? { gender: data.gender } : {}),
    ...(data.group_age ? { group_age: data.group_age } : {}),
    ...(data.occupation ? { occupation: data.occupation } : {}),
    ...(data.contact_type ? { contact_type: data.contact_type } : {}),
    ...(data.status ? { status: data.status } : {}),
  }
}
