/**
 * Admin-facing external access token management (settings.manage gated).
 * The plaintext token is returned EXACTLY ONCE (generate) and never stored/logged.
 */
import { headers } from 'next/headers'
import { ErrorCode, type ActionResult } from '@/types/api'
import { NotFoundError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { accessTokenRepository } from '@/server/repositories/access-token.repository'
import { userRepository } from '@/server/repositories/user.repository'
import {
  DISPLAY_PREFIX_LENGTH,
  expiryFromTtl,
  generatePlaintextToken,
  hashToken,
  purgeCutoff,
} from '@/server/services/access-token.service'
import type { AccessTokenDTO, ApiAccessToken, CreatedAccessToken } from '@/types/access-token'
import { deleteAccessTokenSchema, generateAccessTokenSchema } from '../schemas/access-token.schema'
import { logger } from '@/lib/logger'

function fail(code: ErrorCode, message: string, field?: string): ActionResult<never> {
  return { success: false, error: { code, message, ...(field ? { field } : {}) } }
}

const UNAUTHORIZED = () => fail(ErrorCode.UNAUTHORIZED, 'You must be logged in')
const FORBIDDEN = () => fail(ErrorCode.FORBIDDEN, 'Only administrators can manage access tokens')
const RATE_LIMITED = () =>
  fail(ErrorCode.RATE_LIMIT_EXCEEDED, 'Too many requests. Please slow down.')

const internalError = (op: string, error: unknown): ActionResult<never> => {
  logger.error(`Unexpected error in access-tokens.${op}:`, error)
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

async function toDtos(rows: ApiAccessToken[], now = new Date()): Promise<AccessTokenDTO[]> {
  const userIds = [
    ...new Set(
      rows
        .map((r) => r.created_by_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    ),
  ]
  const users = await userRepository.findUsersByIds(userIds)
  const nameById = new Map(users.map((u) => [u.id, u.full_name]))
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    token_prefix: r.token_prefix,
    expires_at: r.expires_at.toISOString(),
    last_used_at: r.last_used_at ? r.last_used_at.toISOString() : null,
    created_at: r.created_at.toISOString(),
    created_by:
      r.created_by_id && nameById.has(r.created_by_id)
        ? { id: r.created_by_id, full_name: nameById.get(r.created_by_id)! }
        : null,
    expired: r.expires_at.getTime() <= now.getTime(),
  }))
}

/**
 * List for the admin table. Runs the lazy retention purge FIRST (rows expired
 * more than TOKEN_PURGE_GRACE_DAYS ago are hard-deleted, audited with this admin
 * as actor) so the table never shows long-dead credentials.
 */
export async function listAccessTokens(): Promise<ActionResult<AccessTokenDTO[]>> {
  try {
    const reqHeaders = await headers()
    const session = await resolvePermissions({ requireActive: true })
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    await accessTokenRepository.purgeExpiredBefore(purgeCutoff(), ctx)

    const rows = await accessTokenRepository.listAll()
    return { success: true, data: await toDtos(rows) }
  } catch (error) {
    return internalError('listAccessTokens', error)
  }
}

/** Generate: server-side random token; plaintext returned once in the response. */
export async function generateAccessToken(raw: unknown): Promise<ActionResult<CreatedAccessToken>> {
  try {
    const reqHeaders = await headers()
    const session = await resolvePermissions({ requireActive: true })
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    const allowed = await rateLimitService.checkLimit(
      `administration:token:generate:${session.userId}`,
      SERVER_ACTION_RATE_LIMIT.max,
      SERVER_ACTION_RATE_LIMIT.windowMs
    )
    if (!allowed) return RATE_LIMITED()

    const parsed = generateAccessTokenSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    const plaintext = generatePlaintextToken()
    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const row = await accessTokenRepository.create(
      {
        name: data.name,
        description: data.description ?? null,
        token_prefix: plaintext.slice(0, DISPLAY_PREFIX_LENGTH),
        token_hash: hashToken(plaintext),
        expires_at: expiryFromTtl(data.ttl_days),
      },
      ctx
    )
    const [dto] = await toDtos([row])
    return { success: true, data: { token: plaintext, dto: dto! } }
  } catch (error) {
    return internalError('generateAccessToken', error)
  }
}

/** Revoke: immediate hard delete (audited). */
export async function deleteAccessToken(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const reqHeaders = await headers()
    const session = await resolvePermissions({ requireActive: true })
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('settings.manage')) return FORBIDDEN()
    const allowed = await rateLimitService.checkLimit(
      `administration:token:delete:${session.userId}`,
      SERVER_ACTION_RATE_LIMIT.max,
      SERVER_ACTION_RATE_LIMIT.windowMs
    )
    if (!allowed) return RATE_LIMITED()

    const parsed = deleteAccessTokenSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    await accessTokenRepository.remove(parsed.data.id, ctx)
    return { success: true, data: { id: parsed.data.id } }
  } catch (error) {
    if (error instanceof NotFoundError) return fail(ErrorCode.NOT_FOUND, error.message)
    return internalError('deleteAccessToken', error)
  }
}
