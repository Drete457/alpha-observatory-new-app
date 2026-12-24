/**
 * `login`/`logout`/`export`/`import` style rows that have no table mutation to hook remain
 * manual INSERTs (src/server/auth/queries.ts writeAuthAuditRow); trigger-written actions
 * must NEVER be inserted manually here.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { auditLogs } from '@/server/db/schema'
import type { DatabaseTransaction } from '@/server/db/client'
import { extractRequestContext } from '@/server/auth/utils'
import { logger } from '@/lib/logger'

export interface AuditContext {
  userId: string | null
  ip: string | null
  userAgent: string | null
}

export async function setAuditContext(tx: DatabaseTransaction, ctx: AuditContext): Promise<void> {
  await tx.execute(
    sql`SET @audit_user_id = ${ctx.userId}, @audit_ip = ${ctx.ip}, @audit_user_agent = ${ctx.userAgent}`
  )
}

/**
 * Best-effort request attribution for server actions: session user id + client hints.
 * Missing headers degrade to NULLs (audit rows keep ip/user_agent nullable by design).
 * IP extraction shares clientIpFromHeaders (last-hop = unforgeable without trusted
 * proxies; see the security note there).
 */
export function auditContextFromRequest(userId: string, headers: Headers): AuditContext {
  const { ip, userAgent } = extractRequestContext(headers)
  return { userId, ip, userAgent }
}

export async function writeExportAuditRow(params: {
  userId: string
  ctx: AuditContext
  rows: number
  filters: Record<string, unknown>
}): Promise<void> {
  try {
    // Dynamic import resolves the SAME singleton/pool — no behavioral difference, only a
    // side-effect-free module graph for non-runtime consumers (see import note above).
    const { db } = await import('@/server/db/client')
    await db.transaction(async (tx) => {
      await setAuditContext(tx, params.ctx)
      await tx.insert(auditLogs).values({
        id: randomUUID(),
        action: 'export',
        user_id: params.userId,
        entity_type: 'users',
        entity_id: 'csv-export',
        previous_data: null,
        new_data: { rows: params.rows, filters: params.filters },
        ip_address: params.ctx.ip,
        user_agent: params.ctx.userAgent,
      })
    })
  } catch (error) {
    logger.error('[audit] failed to write export audit row', error)
  }
}
