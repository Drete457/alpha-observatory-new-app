import { headers } from 'next/headers'
import { ErrorCode, type ActionResult } from '@/types/api'
import { AlreadyExistsError, InvalidStateError, NotFoundError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { settingsRepository } from '@/server/repositories/settings.repository'
import { roleRepository } from '@/server/repositories/role.repository'
import { userRepository } from '@/server/repositories/user.repository'
import type {
  CountryWithUsage,
  GenericSetting,
  GenericSettingDTO,
  RolesMatrix,
  SocialNetworkWithUsage,
} from '@/types/settings'
import {
  coerceSettingValue,
  createCountrySchema,
  createSocialNetworkSchema,
  deleteCountrySchema,
  deleteGenericSettingSchema,
  setRolePermissionsSchema,
  setSocialNetworkActiveSchema,
  updateCountrySchema,
  upsertGenericSettingSchema,
  type UpsertGenericSettingFormInput,
} from '../schemas/settings.schema'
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
  logger.error(`Unexpected error in administration.${op}:`, error)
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
  if (error instanceof NotFoundError) {
    return fail(ErrorCode.NOT_FOUND, error.message)
  }
  if (error instanceof AlreadyExistsError) {
    return fail(ErrorCode.ALREADY_EXISTS, error.message, 'code')
  }
  if (error instanceof InvalidStateError) {
    return fail(ErrorCode.INVALID_STATE, error.message)
  }
  return null
}

function rateLimit(session: ResolvedSession, bucket: string): Promise<boolean> {
  return rateLimitService.checkLimit(
    `administration:${bucket}:${session.userId}`,
    SERVER_ACTION_RATE_LIMIT.max,
    SERVER_ACTION_RATE_LIMIT.windowMs
  )
}

// ---------------------------------------------------------------------------
// DTO assembly
// ---------------------------------------------------------------------------

/** Rows → DTOs; updated_by resolved in ONE findUsersByIds batch (never N+1). */
export async function toGenericSettingDtos(rows: GenericSetting[]): Promise<GenericSettingDTO[]> {
  const userIds = [
    ...new Set(
      rows
        .map((r) => r.updated_by_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    ),
  ]
  const userRows = await userRepository.findUsersByIds(userIds)
  const nameById = new Map(userRows.map((u) => [u.id, u.full_name]))
  return rows.map((r) => ({
    id: r.id,
    value: r.value,
    type: r.type,
    description: r.description,
    updated_at: r.updated_at.toISOString(),
    updated_by:
      r.updated_by_id && nameById.has(r.updated_by_id)
        ? { id: r.updated_by_id, full_name: nameById.get(r.updated_by_id)! }
        : null,
  }))
}

export async function listGenericSettings(): Promise<ActionResult<GenericSettingDTO[]>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()

    const rows = await settingsRepository.listAll()
    return { success: true, data: await toGenericSettingDtos(rows) }
  } catch (error) {
    return internalError('listGenericSettings', error)
  }
}

export async function upsertGenericSetting(raw: unknown): Promise<ActionResult<GenericSettingDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'setting:upsert'))) return RATE_LIMITED()

    const parsed = upsertGenericSettingSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data: UpsertGenericSettingFormInput = parsed.data

    const value = coerceSettingValue(data.type, data.value)
    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const saved = await settingsRepository.upsert(
      {
        id: data.id,
        value,
        type: data.type,
        description: data.description,
      },
      ctx
    )
    const [dto] = await toGenericSettingDtos([saved])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('upsertGenericSetting', error)
  }
}

export async function deleteGenericSetting(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'setting:delete'))) return RATE_LIMITED()

    const parsed = deleteGenericSettingSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    await settingsRepository.remove(parsed.data.id, ctx)
    return { success: true, data: { id: parsed.data.id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('deleteGenericSetting', error)
  }
}

export async function listCountries(): Promise<ActionResult<CountryWithUsage[]>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()

    return { success: true, data: await settingsRepository.listWithUsage() }
  } catch (error) {
    return internalError('listCountries', error)
  }
}

/** Duplicate-code pre-check (uniq_settings_countries_code + collation = race backstop). */
async function guardCountryCode(
  code: string,
  excludeId?: string
): Promise<ActionResult<never> | null> {
  const existing = await settingsRepository.findCountryByCode(code)
  if (existing && existing.id !== excludeId) {
    return fail(ErrorCode.ALREADY_EXISTS, `Country code ${code} already exists`, 'code')
  }
  return null
}

export async function createCountry(raw: unknown): Promise<ActionResult<CountryWithUsage>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'country:create'))) return RATE_LIMITED()

    const parsed = createCountrySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const dup = await guardCountryCode(parsed.data.code)
    if (dup) return dup

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const created = await settingsRepository.createCountry(parsed.data, ctx)
    return { success: true, data: { ...created, users_count: 0 } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('createCountry', error)
  }
}

export async function updateCountry(raw: unknown): Promise<ActionResult<CountryWithUsage>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'country:update'))) return RATE_LIMITED()

    const parsed = updateCountrySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { id, ...patch } = parsed.data

    const existing = await settingsRepository.findCountryById(id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Country not found')

    const dup = await guardCountryCode(patch.code, id)
    if (dup) return dup

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const updated = await settingsRepository.updateCountry(
      id,
      { ...patch, is_active: patch.is_active ?? undefined },
      ctx
    )
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'Country not found')
    const usage = (await settingsRepository.listWithUsage()).find((c) => c.id === id)
    return { success: true, data: usage ?? { ...updated, users_count: 0 } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('updateCountry', error)
  }
}

export async function deleteCountry(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'country:delete'))) return RATE_LIMITED()

    const parsed = deleteCountrySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    await settingsRepository.deleteCountry(parsed.data.id, ctx)
    return { success: true, data: { id: parsed.data.id } }
  } catch (error) {
    return mapKnownError(error) ?? internalError('deleteCountry', error)
  }
}

// ---------------------------------------------------------------------------
// settings_social_networks — APPEND-ONLY catalog (create + activation toggle).
// There is deliberately NO delete and NO rename operation: user_social rows
// snapshot the platform name; deactivating hides a network from NEW picks while
// historical handles keep their meaning (product decision, durable data).
// ---------------------------------------------------------------------------

export async function listSocialNetworks(): Promise<ActionResult<SocialNetworkWithUsage[]>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()

    return { success: true, data: await settingsRepository.listSocialNetworksWithUsage() }
  } catch (error) {
    return internalError('listSocialNetworks', error)
  }
}

export async function createSocialNetwork(
  raw: unknown
): Promise<ActionResult<SocialNetworkWithUsage>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'social-network:create'))) return RATE_LIMITED()

    const parsed = createSocialNetworkSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const dup = await settingsRepository.findSocialNetworkByName(parsed.data.name)
    if (dup) {
      return fail(
        ErrorCode.ALREADY_EXISTS,
        `Social network ${parsed.data.name} already exists`,
        'name'
      )
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const created = await settingsRepository.createSocialNetwork(parsed.data, ctx)
    return {
      success: true,
      data: {
        id: created.id,
        name: created.name,
        is_active: created.is_active,
        created_at: created.created_at.toISOString(),
        users_count: 0,
      },
    }
  } catch (error) {
    if (error instanceof AlreadyExistsError) {
      return fail(ErrorCode.ALREADY_EXISTS, 'Social network already exists', 'name')
    }
    return mapKnownError(error) ?? internalError('createSocialNetwork', error)
  }
}

export async function setSocialNetworkActive(
  raw: unknown
): Promise<ActionResult<SocialNetworkWithUsage>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'social-network:toggle'))) return RATE_LIMITED()

    const parsed = setSocialNetworkActiveSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const existing = await settingsRepository.findSocialNetworkById(parsed.data.id)
    if (!existing) return fail(ErrorCode.NOT_FOUND, 'Social network not found')

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const updated = await settingsRepository.setSocialNetworkActive(
      parsed.data.id,
      parsed.data.is_active,
      ctx
    )
    if (!updated) return fail(ErrorCode.NOT_FOUND, 'Social network not found')
    const usage = (await settingsRepository.listSocialNetworksWithUsage()).find(
      (n) => n.id === parsed.data.id
    )
    return {
      success: true,
      data: usage ?? {
        id: updated.id,
        name: updated.name,
        is_active: updated.is_active,
        created_at: updated.created_at.toISOString(),
        users_count: 0,
      },
    }
  } catch (error) {
    return mapKnownError(error) ?? internalError('setSocialNetworkActive', error)
  }
}

/** Matrix with REAL permission ids (contract listRolesWithPermissions synthesizes fake ones). */
export async function getRolesMatrix(): Promise<ActionResult<RolesMatrix>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    // Read is open to every active session (D4); writes below gate on settings.manage.

    const [roleRows, permissionRows] = await Promise.all([
      roleRepository.listRolePermissionIds(),
      roleRepository.listPermissions(),
    ])
    return {
      success: true,
      data: {
        roles: roleRows.map(({ role, permission_ids }) => ({
          ...role,
          permissions: permission_ids,
        })),
        permissions: permissionRows,
      },
    }
  } catch (error) {
    return internalError('getRolesMatrix', error)
  }
}

/**
 * Full replacement per role (minimal-diff inside one audited tx — repository).
 * Self-lockout guard (D8): an Admin may not strip settings.manage from the role THEY
 * act through (their fresh DB role_id) — that would silently lock every remaining
 * admin out of this very page. Role creation/deletion is out of scope (seed-only,
 * is_system roles; the plan ships no roles CRUD).
 */
export async function setRolePermissions(raw: unknown): Promise<ActionResult<RolesMatrix>> {
  try {
    const reqHeaders = await headers()
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    if (!(await rateLimit(session, 'role:permissions'))) return RATE_LIMITED()

    const parsed = setRolePermissionsSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const { role_id, permission_ids } = parsed.data

    const manageKey = (await roleRepository.listPermissions()).find(
      (p) => p.key === 'settings.manage'
    )
    // permission_ids carry ids (not keys) — compare against the real settings.manage id.
    if (manageKey && role_id === session.roleId && !permission_ids.includes(manageKey.id)) {
      return fail(
        ErrorCode.INVALID_STATE,
        'You cannot remove settings.manage from your own role (it would lock you out of Administration)'
      )
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    await roleRepository.setRolePermissions(role_id, permission_ids, ctx)
    return await getRolesMatrix()
  } catch (error) {
    return mapKnownError(error) ?? internalError('setRolePermissions', error)
  }
}
