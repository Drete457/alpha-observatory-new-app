/**
 * External READ-ONLY data API for AI/automation clients (Bearer access tokens).
 *
 * Security contract:
 * - authentication: `Authorization: Bearer aoat_…` → SHA-256 hash lookup (unique
 *   index) + constant-time compare + expires_at check. Expired/unknown → null.
 * - authorization: tokens are READ-ONLY by design — this service exposes only
 *   whitelisted datasets/columns through existing typed repositories. No mutation
 *   path exists here at all.
 * - rate limit: per token id (60 requests/min) — an AI polling loop cannot hammer
 *   the DB; keyed by token (not IP) so one abusive client cannot burn others' quota.
 * - audit: one manual 'export' row per request (permitted manual action, same
 *   contract as CSV export), actor = the admin who CREATED the token, payload
 *   records token id/name + dataset + row count. Best-effort: never blocks reads.
 * - heartbeat: last_used_at touched at most once/min (unaudited operational write).
 * - retention: expired rows are purged lazily here too (auth attempt sweeps rows
 *   older than expiry + grace), so a dead token disappears even if no admin logs in.
 */
import { randomUUID } from 'node:crypto'
import { auditLogs } from '@/server/db/schema'
import { accessTokenRepository } from '@/server/repositories/access-token.repository'
import { activityRepository } from '@/server/repositories/activity.repository'
import { settingsRepository } from '@/server/repositories/settings.repository'
import { userRepository } from '@/server/repositories/user.repository'
import {
  hashToken,
  isPlausibleToken,
  purgeCutoff,
  tokenHashMatches,
} from '@/server/services/access-token.service'
import { setAuditContext, type AuditContext } from '@/server/services/audit.service'
import { rateLimitService } from '@/server/services/rate-limit.service'
import { extractRequestContext } from '@/server/auth/utils'
import { EXTERNAL_DATASETS, type ApiAccessToken, type ExternalDataset } from '@/types/access-token'
import { logger } from '@/lib/logger'

export const EXTERNAL_RATE_LIMIT = { max: 60, windowMs: 60_000 } as const

/** Authenticated token or null — NEVER throws for bad credentials. */
export async function authenticateExternalToken(
  authorizationHeader: string | null,
  headers: Headers
): Promise<ApiAccessToken | null> {
  if (!authorizationHeader) return null
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim())
  const presented = match?.[1]?.trim()
  if (!presented || !isPlausibleToken(presented)) return null

  const row = await accessTokenRepository.findByHash(hashToken(presented))
  if (!row) return null
  if (!tokenHashMatches(row.token_hash, presented)) return null
  if (row.expires_at.getTime() <= Date.now()) {
    // Lazy retention sweep (actor-less): dead credentials vanish 3 days post-expiry
    // even without admin traffic. Fire-and-forget; auth already decided.
    const { ip, userAgent } = extractRequestContext(headers)
    void accessTokenRepository
      .purgeExpiredBefore(purgeCutoff(), { userId: null, ip, userAgent })
      .catch((error) => logger.error('[external-api] lazy purge failed', error))
    return null
  }
  return row
}

export interface ExternalQueryResult {
  dataset: ExternalDataset
  rows: unknown[]
  nextCursor: string | null
}

/** Whitelisted read: users (no deleted rows, no credentials), activities, countries. */
export async function queryExternalDataset(
  token: ApiAccessToken,
  dataset: string,
  params: { limit?: number; cursor?: string | null; search?: string },
  headers: Headers
): Promise<
  | { ok: true; result: ExternalQueryResult }
  | { ok: false; reason: 'RATE_LIMITED' | 'INVALID_DATASET' }
> {
  if (!(EXTERNAL_DATASETS as readonly string[]).includes(dataset)) {
    return { ok: false, reason: 'INVALID_DATASET' }
  }
  const allowed = await rateLimitService.checkLimit(
    `external-api:${token.id}`,
    EXTERNAL_RATE_LIMIT.max,
    EXTERNAL_RATE_LIMIT.windowMs
  )
  if (!allowed) return { ok: false, reason: 'RATE_LIMITED' }

  const pagination = { limit: params.limit ?? 50, cursor: params.cursor ?? undefined }
  let result: ExternalQueryResult

  if (dataset === 'users') {
    const page = await userRepository.findAll(
      params.search ? { search: params.search } : {},
      pagination
    )
    result = {
      dataset: 'users',
      // Explicit projection — internal columns (deleted_by, …) never leave.
      rows: page.data.map((u) => ({
        id: u.id,
        full_name: u.full_name,
        email: u.email,
        status: u.status,
        role_id: u.role_id,
        country_id: u.country_id,
        occupation: u.occupation,
        contact_type: u.contact_type,
        gender: u.gender,
        group_age: u.group_age,
        created_at: u.created_at.toISOString(),
      })),
      nextCursor: page.nextCursor,
    }
  } else if (dataset === 'activities') {
    const page = await activityRepository.findActivityPage(
      params.search ? { search: params.search } : {},
      pagination
    )
    result = {
      dataset: 'activities',
      rows: page.data.map((a) => ({
        id: a.id,
        title: a.title,
        activity_type_id: a.activity_type_id,
        activity_date: a.activity_date.toISOString(),
        notes: a.notes,
        created_at: a.created_at.toISOString(),
      })),
      nextCursor: page.nextCursor,
    }
  } else {
    const countries = await settingsRepository.listWithUsage()
    const needle = params.search?.toLowerCase()
    const filtered = needle
      ? countries.filter(
          (c) => c.name.toLowerCase().includes(needle) || c.code.toLowerCase().includes(needle)
        )
      : countries
    result = { dataset: 'countries', rows: filtered, nextCursor: null }
  }

  // Operational heartbeat + audit — both best-effort, never block the response.
  void accessTokenRepository
    .touch(token.id)
    .catch((error) => logger.error('[external-api] touch failed', error))
  void writeExternalAuditRow(token, result, headers)

  return { ok: true, result }
}

/** Manual 'export' audit row (no table mutation to hook — same class as CSV export). */
async function writeExternalAuditRow(
  token: ApiAccessToken,
  result: ExternalQueryResult,
  headers: Headers
): Promise<void> {
  try {
    const { ip, userAgent } = extractRequestContext(headers)
    const ctx: AuditContext = { userId: token.created_by_id, ip, userAgent }
    const { db } = await import('@/server/db/client')
    await db.transaction(async (tx) => {
      await setAuditContext(tx, ctx)
      await tx.insert(auditLogs).values({
        id: randomUUID(),
        action: 'export',
        user_id: token.created_by_id,
        entity_type: 'api_access_tokens',
        entity_id: token.id,
        previous_data: null,
        new_data: {
          via: 'external-api',
          token_name: token.name,
          dataset: result.dataset,
          rows: result.rows.length,
        },
        ip_address: ip,
        user_agent: userAgent,
      })
    })
  } catch (error) {
    logger.error('[external-api] failed to write audit row', error)
  }
}
