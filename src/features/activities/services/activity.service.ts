import { headers } from 'next/headers'
import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import { AlreadyExistsError, InvalidStateError, NotFoundError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import {
  activityRepository,
  type ActivityUpdatePatch,
} from '@/server/repositories/activity.repository'
import { activityTypeRepository } from '@/server/repositories/activity-type.repository'
import { activityParticipantRepository } from '@/server/repositories/activity-participant.repository'
import { userRepository } from '@/server/repositories/user.repository'
import type {
  Activity,
  ActivityDTO,
  ActivityFilters,
  ActivityParticipant,
  ActivityParticipantDTO,
  ActivityType,
  ActivityTypeWithUsage,
  CreateActivityInput,
} from '@/types/activity'
import {
  activityFiltersSchema,
  addParticipantSchema,
  createActivitySchema,
  deleteActivitySchema,
  paginationSchema,
  removeParticipantSchema,
  updateActivitySchema,
  type ActivityFormOptions,
} from '../schemas/activity.schema'
import {
  createActivityTypeSchema,
  deleteActivityTypeSchema,
  updateActivityTypeSchema,
  type CreateActivityTypeFormInput,
  type UpdateActivityTypeFormInput,
} from '../schemas/activity-type.schema'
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
  logger.error(`Unexpected error in activities.${op}:`, error)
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

/** Repository/contract errors → ActionResult shapes (race-safe backstops). */
function mapKnownError(error: unknown): ActionResult<never> | null {
  if (error instanceof AlreadyExistsError) {
    return fail(ErrorCode.ALREADY_EXISTS, error.message)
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
    `activities:${bucket}:${session.userId}`,
    SERVER_ACTION_RATE_LIMIT.max,
    SERVER_ACTION_RATE_LIMIT.windowMs
  )
}

/**
 * Activity → ActivityDTO (participants_count via a batched map, type name via a batched
 * lookup). Never N+1: one COUNT-GROUP query + one type query per page.
 */
async function toActivityDtos(
  rows: Activity[],
  counts?: Map<string, number>
): Promise<ActivityDTO[]> {
  // Catalog is small (seeded + admin-managed) — one list query per page, never N+1.
  const [typeRows, countMap] = await Promise.all([
    activityTypeRepository.list(true),
    counts
      ? Promise.resolve(counts)
      : activityRepository.countParticipantsFor(rows.map((r) => r.id)),
  ])
  const typeById = new Map(typeRows.map((t) => [t.id, t]))

  return rows.map((a) => ({
    id: a.id,
    // FK RESTRICT guarantees the type exists; id-as-name is a defensive fallback.
    activity_type: {
      id: a.activity_type_id,
      name: typeById.get(a.activity_type_id)?.name ?? a.activity_type_id,
    },
    activity_date: a.activity_date.toISOString(),
    title: a.title,
    notes: a.notes,
    created_at: a.created_at.toISOString(),
    updated_at: a.updated_at.toISOString(),
    participants_count: countMap.get(a.id) ?? 0,
  }))
}

/** Participant rows → DTOs (user relation batched; deleted users never appear here —
 *  the FK is CASCADE so a HARD user delete removes the roster row; a SOFT delete keeps
 *  it, hence findUsersByIds — which excludes deleted rows — falls back to the id). */
async function toParticipantDtos(rows: ActivityParticipant[]): Promise<ActivityParticipantDTO[]> {
  const userIds = [...new Set(rows.map((r) => r.user_id))]
  const userRows = await userRepository.findUsersByIds(userIds)
  const userById = new Map(userRows.map((u) => [u.id, u]))
  return rows.map((p) => {
    const user = userById.get(p.user_id)
    return {
      id: p.id,
      user: user
        ? { id: user.id, full_name: user.full_name, email: user.email }
        : { id: p.user_id, full_name: '(deleted user)', email: '' },
      attended_at: p.attended_at ? p.attended_at.toISOString() : null,
      notes: p.notes,
    }
  })
}

// ---------------------------------------------------------------------------
// Activities — read path
// ---------------------------------------------------------------------------

/** Activities page (soft-deleted excluded; filters: type + date range + search). */
export async function listActivities(
  rawFilters: unknown,
  rawPagination: unknown
): Promise<ActionResult<PaginatedResponse<ActivityDTO>>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.read')) return FORBIDDEN()

    const filtersParse = activityFiltersSchema.safeParse(rawFilters ?? {})
    if (!filtersParse.success) return zodIssue(filtersParse.error)
    const paginationParse = paginationSchema.safeParse(rawPagination ?? {})
    if (!paginationParse.success) return zodIssue(paginationParse.error)

    const page = await activityRepository.findActivityPage(
      filtersParse.data as ActivityFilters,
      paginationParse.data
    )
    const dtos = await toActivityDtos(page.data)
    return { success: true, data: { ...page, data: dtos } }
  } catch (error) {
    return internalError('listActivities', error)
  }
}

/** Single activity for the detail/roster page. activities.read. */
export async function getActivityDetail(id: string): Promise<ActionResult<ActivityDTO>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.read')) return FORBIDDEN()

    const activity = await activityRepository.findById(id)
    if (!activity) return fail(ErrorCode.NOT_FOUND, 'Activity not found')
    const [dto] = await toActivityDtos([activity])
    return { success: true, data: dto! }
  } catch (error) {
    return internalError('getActivityDetail', error)
  }
}

/** Roster of an activity's participants. activities.read. */
export async function listParticipants(
  activityId: string
): Promise<ActionResult<ActivityParticipantDTO[]>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.read')) return FORBIDDEN()

    const activity = await activityRepository.findById(activityId)
    if (!activity) return fail(ErrorCode.NOT_FOUND, 'Activity not found')
    const rows = await activityParticipantRepository.listByActivity(activityId)
    const dtos = await toParticipantDtos(rows)
    return { success: true, data: dtos }
  } catch (error) {
    return internalError('listParticipants', error)
  }
}

/** Form/filter options: ACTIVE types + collaborator picker (first ≤100). activities.read. */
export async function getActivityFormOptions(): Promise<ActionResult<ActivityFormOptions>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.read')) return FORBIDDEN()

    const [types, usersPage] = await Promise.all([
      activityTypeRepository.list(false), // active types only for the pickers
      userRepository.findAll({}, { limit: 100 }),
    ])
    return {
      success: true,
      data: {
        activityTypes: types.map((t) => ({ id: t.id, name: t.name })),
        users: usersPage.data.map((u) => ({ id: u.id, full_name: u.full_name })),
      },
    }
  } catch (error) {
    return internalError('getActivityFormOptions', error)
  }
}

// ---------------------------------------------------------------------------
// Activities — write path
// ---------------------------------------------------------------------------

/** Type must exist and be active for NEW activities (schema comment on is_active). */
async function validateActiveType(typeId: string): Promise<ActionResult<never> | null> {
  const type = await activityTypeRepository.findById(typeId)
  if (!type) return fail(ErrorCode.VALIDATION_ERROR, 'Unknown activity type', 'activity_type_id')
  if (!type.is_active) {
    return fail(
      ErrorCode.INVALID_STATE,
      'This activity type is inactive and cannot be used for new activities',
      'activity_type_id'
    )
  }
  return null
}

/** Create (activities.write). */
export async function createActivity(raw: unknown): Promise<ActionResult<ActivityDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'create'))) return RATE_LIMITED()

    const parsed = createActivitySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    const typeError = await validateActiveType(data.activity_type_id)
    if (typeError) return typeError

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const input: CreateActivityInput = {
      activity_type_id: data.activity_type_id,
      activity_date: data.activity_date,
      title: data.title,
      ...(data.notes ? { notes: data.notes } : {}),
    }
    const created = await activityRepository.create(input, ctx)
    const [dto] = await toActivityDtos([created], new Map([[created.id, 0]]))
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('createActivity', error)
  }
}

export async function updateActivity(raw: unknown): Promise<ActionResult<ActivityDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'update'))) return RATE_LIMITED()

    const parsed = updateActivitySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    const existing = await activityRepository.findById(data.id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Activity not found')

    if (
      data.activity_type_id !== undefined &&
      data.activity_type_id !== existing.activity_type_id
    ) {
      const typeError = await validateActiveType(data.activity_type_id)
      if (typeError) return typeError
    }

    // NOT NULL columns arrive only as valid strings (schema); notes may be null ("clear").
    const patch: ActivityUpdatePatch = {}
    if (data.activity_type_id !== undefined) patch.activity_type_id = data.activity_type_id
    if (data.activity_date !== undefined) patch.activity_date = data.activity_date
    if (data.title !== undefined) patch.title = data.title
    if (data.notes !== undefined) patch.notes = data.notes

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const updated = await activityRepository.update(data.id, patch, ctx)
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'Activity not found')
    const counts = await activityRepository.countParticipantsFor([updated.id])
    const [dto] = await toActivityDtos([updated], counts)
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('updateActivity', error)
  }
}

/** Soft delete (activities.delete — Admin only in the seed mapping). */
export async function deleteActivity(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.delete')) return FORBIDDEN()
    if (!(await rateLimit(session, 'delete'))) return RATE_LIMITED()

    const parsed = deleteActivitySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { id } = parsed.data

    const existing = await activityRepository.findById(id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Activity not found')

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const deleted = await activityRepository.softDelete(id, session.userId, ctx)
    if (!deleted) return fail(ErrorCode.NOT_FOUND, 'Activity not found')
    return { success: true, data: { id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('deleteActivity', error)
  }
}

export async function addParticipant(raw: unknown): Promise<ActionResult<ActivityParticipantDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'participant'))) return RATE_LIMITED()

    const parsed = addParticipantSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { activity_id, user_id, attended_at, notes } = parsed.data

    const activity = await activityRepository.findById(activity_id)
    if (!activity) return fail(ErrorCode.NOT_FOUND, 'Activity not found')

    // Soft-deleted users must not be attachable (findById excludes deleted rows).
    const user = await userRepository.findById(user_id)
    if (!user) return fail(ErrorCode.VALIDATION_ERROR, 'Unknown user', 'user_id')

    const dup = await activityParticipantRepository.findByPair(activity_id, user_id)
    if (dup) {
      return fail(ErrorCode.ALREADY_EXISTS, 'This user is already a participant', 'user_id')
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const created = await activityParticipantRepository.add(
      {
        activity_id,
        user_id,
        attended_at: attended_at ? new Date(attended_at) : null,
        notes: notes ?? null,
      },
      ctx
    )
    const [dto] = await toParticipantDtos([created])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('addParticipant', error)
  }
}

/** Remove a collaborator from the roster (hard delete; audit via trigger). */
export async function removeParticipant(
  raw: unknown
): Promise<ActionResult<{ activity_id: string; user_id: string }>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'participant'))) return RATE_LIMITED()

    const parsed = removeParticipantSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { activity_id, user_id } = parsed.data

    const activity = await activityRepository.findById(activity_id)
    if (!activity) return fail(ErrorCode.NOT_FOUND, 'Activity not found')

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const removed = await activityParticipantRepository.remove(activity_id, user_id, ctx)
    if (!removed) {
      return fail(ErrorCode.NOT_FOUND, 'Participant not found in this activity')
    }
    return { success: true, data: { activity_id, user_id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('removeParticipant', error)
  }
}

/** Catalog with usage counts (delete protection is RESTRICT — the count is shown). */
export async function listActivityTypes(
  includeInactive = true
): Promise<ActionResult<ActivityTypeWithUsage[]>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('activities.read')) return FORBIDDEN()

    const rows = await activityTypeRepository.list(includeInactive)
    return { success: true, data: rows }
  } catch (error) {
    return internalError('listActivityTypes', error)
  }
}

/** Create type (settings.manage). uniq name pre-check + index backstop. */
export async function createActivityType(raw: unknown): Promise<ActionResult<ActivityType>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage'))
      return FORBIDDEN('Only administrators can manage activity types')
    if (!(await rateLimit(session, 'type-create'))) return RATE_LIMITED()

    const parsed = createActivityTypeSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data: CreateActivityTypeFormInput = parsed.data

    const dup = await activityTypeRepository.findByName(data.name)
    if (dup) {
      return fail(
        ErrorCode.ALREADY_EXISTS,
        'An activity type with this name already exists',
        'name'
      )
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const created = await activityTypeRepository.create(
      {
        name: data.name,
        ...(data.description ? { description: data.description } : {}),
        ...(data.is_active !== undefined ? { is_active: data.is_active } : {}),
      },
      ctx
    )
    return { success: true, data: created }
  } catch (error) {
    return mapKnownError(error) ?? internalError('createActivityType', error)
  }
}

/** Update type (settings.manage): rename / edit description / toggle is_active. */
export async function updateActivityType(raw: unknown): Promise<ActionResult<ActivityType>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage'))
      return FORBIDDEN('Only administrators can manage activity types')
    if (!(await rateLimit(session, 'type-update'))) return RATE_LIMITED()

    const parsed = updateActivityTypeSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data: UpdateActivityTypeFormInput = parsed.data

    const existing = await activityTypeRepository.findById(data.id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Activity type not found')

    if (data.name && data.name !== existing.name) {
      const dup = await activityTypeRepository.findByName(data.name)
      if (dup) {
        return fail(
          ErrorCode.ALREADY_EXISTS,
          'An activity type with this name already exists',
          'name'
        )
      }
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const { id, ...patch } = data
    const updated = await activityTypeRepository.update(id, patch, ctx)
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'Activity type not found')
    return { success: true, data: updated }
  } catch (error) {
    return mapKnownError(error) ?? internalError('updateActivityType', error)
  }
}

export async function deleteActivityType(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage'))
      return FORBIDDEN('Only administrators can manage activity types')
    if (!(await rateLimit(session, 'type-delete'))) return RATE_LIMITED()

    const parsed = deleteActivityTypeSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { id } = parsed.data

    const existing = await activityTypeRepository.findById(id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Activity type not found')

    const [usage] = (await activityTypeRepository.list(true)).filter((t) => t.id === id)
    if (usage && usage.activities_count > 0) {
      return fail(
        ErrorCode.INVALID_STATE,
        'This activity type is used by existing activities. Delete or reassign them first.'
      )
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const removed = await activityTypeRepository.remove(id, ctx)
    if (!removed) return fail(ErrorCode.NOT_FOUND, 'Activity type not found')
    return { success: true, data: { id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('deleteActivityType', error)
  }
}
