import { headers } from 'next/headers'
import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import { AlreadyExistsError, InvalidStateError, NotFoundError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { roleRepository } from '@/server/repositories/role.repository'
import { pendingRegistrationRepository } from '@/server/repositories/pending-registration.repository'
import { userRepository } from '@/server/repositories/user.repository'
import type { PendingRegistration, PendingRegistrationDTO } from '@/types/pending-registration'
import type { CreateUserInput, UserDTO } from '@/types/user'
import { toUserDtos } from '@/features/users/services/user.service'
import {
  approveRegistrationSchema,
  pendingFiltersSchema,
  paginationSchema,
  rejectRegistrationSchema,
  type PendingFilters,
} from '../schemas/approval.schema'
import { logger } from '@/lib/logger'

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
  logger.error(`Unexpected error in approvals.${op}:`, error)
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

/** Repository/contract errors → ActionResult shapes (approve/reject backstops). */
function mapKnownError(error: unknown): ActionResult<never> | null {
  if (error instanceof AlreadyExistsError) {
    return fail(ErrorCode.ALREADY_EXISTS, 'A user with this email already exists', 'email')
  }
  if (error instanceof InvalidStateError) {
    return fail(ErrorCode.INVALID_STATE, error.message)
  }
  if (error instanceof NotFoundError) {
    return fail(ErrorCode.NOT_FOUND, error.message)
  }
  return null
}

function rateLimit(session: ResolvedSession, bucket: string): Promise<boolean> {
  return rateLimitService.checkLimit(
    `approvals:${bucket}:${session.userId}`,
    SERVER_ACTION_RATE_LIMIT.max,
    SERVER_ACTION_RATE_LIMIT.windowMs
  )
}

export async function toPendingDtos(
  rows: PendingRegistration[]
): Promise<PendingRegistrationDTO[]> {
  const refIds = [
    ...new Set(
      rows
        .flatMap((r) => [
          r.followed_by_id,
          r.contacted_by_id,
          r.reviewed_by_id,
          r.promoted_to_user_id,
        ])
        .filter((v): v is string => Boolean(v))
    ),
  ]
  const roleIds = [...new Set(rows.map((r) => r.role_id).filter((v): v is string => Boolean(v)))]
  const countryIds = [
    ...new Set(rows.map((r) => r.country_id).filter((v): v is string => Boolean(v))),
  ]

  const [userRows, roleRows, countryRows] = await Promise.all([
    userRepository.findUsersByIds(refIds),
    userRepository.findRolesByIds(roleIds),
    userRepository.findCountriesByIds(countryIds),
  ])
  const userById = new Map(userRows.map((u) => [u.id, u]))
  const roleById = new Map(roleRows.map((r) => [r.id, r]))
  const countryById = new Map(countryRows.map((c) => [c.id, c]))

  const nameOf = (id: string | null) => {
    if (!id) return null
    const u = userById.get(id)
    return u ? { id: u.id, full_name: u.full_name } : null
  }

  return rows.map((r) => ({
    id: r.id,
    full_name: r.full_name,
    email: r.email,
    ip_address: null,
    user_agent: null,
    local_hour: r.local_hour,
    media_contacted: r.media_contacted,
    social: r.social,
    // Contract converts only submitted_at/reviewed_at to ISO; Date survives RSC/action
    // serialization (React payload natively supports Date).
    first_activity_date: r.first_activity_date,
    gender: r.gender,
    group_age: r.group_age,
    occupation: r.occupation,
    contact_type: r.contact_type,
    status: r.status,
    submitted_at: r.submitted_at.toISOString(),
    reviewed_at: r.reviewed_at ? r.reviewed_at.toISOString() : null,
    review_notes: r.review_notes,
    followed_by: nameOf(r.followed_by_id),
    country: r.country_id ? (countryById.get(r.country_id) ?? null) : null,
    contacted_by: nameOf(r.contacted_by_id),
    role: r.role_id ? (roleById.get(r.role_id) ?? null) : null,
    reviewed_by: nameOf(r.reviewed_by_id),
    promoted_to_user: nameOf(r.promoted_to_user_id),
  }))
}

// ---------------------------------------------------------------------------
// Read path
// ---------------------------------------------------------------------------

export async function listPending(
  rawFilters: unknown,
  rawPagination: unknown
): Promise<ActionResult<PaginatedResponse<PendingRegistrationDTO>>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('approvals.review')) return FORBIDDEN()

    const filtersParse = pendingFiltersSchema.safeParse(rawFilters ?? {})
    if (!filtersParse.success) return zodIssue(filtersParse.error)
    const paginationParse = paginationSchema.safeParse(rawPagination ?? {})
    if (!paginationParse.success) return zodIssue(paginationParse.error)

    const page = await pendingRegistrationRepository.findPendingPage(
      filtersParse.data as PendingFilters,
      paginationParse.data
    )
    const dtos = await toPendingDtos(page.data)
    const collided = await pendingRegistrationRepository.findEmailsWithUserRows(
      dtos.map((d) => d.email)
    )
    for (const dto of dtos) {
      dto.email_exists_in_users = collided.has(dto.email)
    }
    return { success: true, data: { ...page, data: dtos } }
  } catch (error) {
    return internalError('listPending', error)
  }
}

/** Single pending row for the review detail card. approvals.review. */
export async function getPendingDetail(id: string): Promise<ActionResult<PendingRegistrationDTO>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('approvals.review')) return FORBIDDEN()

    const row = await pendingRegistrationRepository.findById(id)
    if (!row) return fail(ErrorCode.NOT_FOUND, 'Registration not found')
    const [dto] = await toPendingDtos([row])
    const collided = await pendingRegistrationRepository.findEmailsWithUserRows([dto.email])
    dto.email_exists_in_users = collided.has(dto.email)
    return { success: true, data: dto! }
  } catch (error) {
    return internalError('getPendingDetail', error)
  }
}

// ---------------------------------------------------------------------------
// Write path
// ---------------------------------------------------------------------------

function pendingToUserInput(pending: PendingRegistration): Omit<CreateUserInput, 'role_id'> & {
  role_id?: string
} {
  return {
    full_name: pending.full_name,
    email: pending.email,
    ...(pending.followed_by_id ? { followed_by_id: pending.followed_by_id } : {}),
    ...(pending.country_id ? { country_id: pending.country_id } : {}),
    ...(pending.local_hour ? { local_hour: pending.local_hour } : {}),
    ...(pending.media_contacted?.length ? { media_contacted: pending.media_contacted } : {}),
    // Social entries were validated against the ACTIVE catalog at submission time;
    // approval copies them verbatim (a since-deactivated platform keeps its handle).
    ...(pending.social?.length ? { social: pending.social } : {}),
    ...(pending.first_activity_date
      ? { first_activity_date: pending.first_activity_date.toISOString() }
      : {}),
    ...(pending.contacted_by_id ? { contacted_by_id: pending.contacted_by_id } : {}),
    ...(pending.gender ? { gender: pending.gender } : {}),
    ...(pending.group_age ? { group_age: pending.group_age } : {}),
    ...(pending.occupation ? { occupation: pending.occupation } : {}),
    ...(pending.contact_type ? { contact_type: pending.contact_type } : {}),
  }
}

export async function approveRegistration(raw: unknown): Promise<ActionResult<UserDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('approvals.approve')) return FORBIDDEN()
    if (!(await rateLimit(session, 'approve'))) return RATE_LIMITED()

    const parsed = approveRegistrationSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { id, review_notes } = parsed.data

    const pending = await pendingRegistrationRepository.findById(id)
    if (!pending) return fail(ErrorCode.NOT_FOUND, 'Registration not found')
    if (pending.status !== 'pending') {
      return fail(ErrorCode.INVALID_STATE, 'Registration has already been reviewed')
    }

    // Friendly duplicate check FIRST (soft-deleted rows still hold uniq_users_email —
    // findByIdWithDeleted-style lookup keeps the message honest; the index is the backstop).
    const emailDup = await userRepository.findByEmail(pending.email)
    if (emailDup) {
      return fail(
        ErrorCode.ALREADY_EXISTS,
        'A user with this email already exists — resolve in the Users module',
        'email'
      )
    }

    // SECURITY: promotion NEVER grants Admin from a pending row. Public registration
    // can no longer set role_id at all; legacy/imported proposals are honored only
    // for non-Admin roles (a tampered/legacy row must not mint an administrator).
    // Elevating to Admin is an explicit Users-module action with its own audit trail.
    let roleId = pending.role_id
    if (roleId) {
      const role = await roleRepository.getRoleById(roleId)
      if (!role || role.name === 'Admin') roleId = null
    }
    if (!roleId) {
      const roles = await roleRepository.listRolesWithPermissions()
      roleId = roles.find((r) => r.name === 'Read')?.id ?? null
    }
    if (!roleId) return fail(ErrorCode.INVALID_STATE, 'No roles configured — seed the database')

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const { user } = await pendingRegistrationRepository.approve(
      id,
      {
        reviewNotes: review_notes ?? null,
        actorUserId: session.userId,
        user: { ...pendingToUserInput(pending), role_id: roleId, status: 'active' },
      },
      ctx
    )

    const [dto] = await toUserDtos([user])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('approveRegistration', error)
  }
}

export async function rejectRegistration(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('approvals.reject')) return FORBIDDEN()
    if (!(await rateLimit(session, 'reject'))) return RATE_LIMITED()

    const parsed = rejectRegistrationSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { id, review_notes } = parsed.data

    const pending = await pendingRegistrationRepository.findById(id)
    if (!pending) return fail(ErrorCode.NOT_FOUND, 'Registration not found')
    if (pending.status !== 'pending') {
      return fail(ErrorCode.INVALID_STATE, 'Registration has already been reviewed')
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    await pendingRegistrationRepository.reject(
      id,
      { reviewNotes: review_notes, actorUserId: session.userId },
      ctx
    )
    return { success: true, data: { id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('rejectRegistration', error)
  }
}
