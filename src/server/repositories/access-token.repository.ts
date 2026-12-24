import { desc, eq, lt, sql } from 'drizzle-orm'
import { apiAccessTokens } from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { NotFoundError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type { ApiAccessToken } from '@/types/access-token'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

type TokenRow = typeof apiAccessTokens.$inferSelect

function toToken(row: TokenRow): ApiAccessToken {
  return { ...row }
}

export interface CreateAccessTokenData {
  name: string
  description: string | null
  token_prefix: string
  token_hash: string
  expires_at: Date
}

function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result
  return Number((header as { affectedRows?: number } | null)?.affectedRows ?? 0)
}

class AccessTokenRepository extends BaseRepository {
  /** Admin listing — newest first. Includes expired-but-not-yet-purged rows. */
  async listAll(tx?: DatabaseTransaction): Promise<ApiAccessToken[]> {
    const rows = await this.client(tx)
      .select()
      .from(apiAccessTokens)
      .orderBy(desc(apiAccessTokens.created_at))
    return rows.map(toToken)
  }

  /** Auth lookup by the SHA-256 hash (unique index). Never selects by plaintext. */
  async findByHash(hash: string, tx?: DatabaseTransaction): Promise<ApiAccessToken | null> {
    const rows = await this.client(tx)
      .select()
      .from(apiAccessTokens)
      .where(eq(apiAccessTokens.token_hash, hash))
      .limit(1)
    return rows[0] ? toToken(rows[0]) : null
  }

  /** Audited create (trigger writes the audit row; only the hash is in the snapshot). */
  async create(data: CreateAccessTokenData, ctx: AuditContext): Promise<ApiAccessToken> {
    const id = generateId()
    return this.withAudit(ctx, async (tx) => {
      await tx.insert(apiAccessTokens).values({
        id,
        name: data.name,
        description: data.description,
        token_prefix: data.token_prefix,
        token_hash: data.token_hash,
        expires_at: data.expires_at,
        created_by_id: ctx.userId,
      })
      const rows = await tx
        .select()
        .from(apiAccessTokens)
        .where(eq(apiAccessTokens.id, id))
        .limit(1)
      if (!rows[0]) throw new NotFoundError('api_access_tokens create succeeded but row missing')
      return toToken(rows[0])
    })
  }

  /** Audited hard delete (revoke). 0 rows → NotFoundError. */
  async remove(id: string, ctx: AuditContext): Promise<void> {
    await this.withAudit(ctx, async (tx) => {
      const result = await tx.delete(apiAccessTokens).where(eq(apiAccessTokens.id, id))
      if (affectedRows(result) === 0) throw new NotFoundError(`Access token ${id} not found`)
    })
  }

  /**
   * Lazy retention purge: hard-deletes rows whose expires_at is older than the
   * cutoff (expiry + grace). Audited like any delete (actor = whoever triggered
   * the sweep). Returns the number of purged rows.
   */
  async purgeExpiredBefore(cutoff: Date, ctx: AuditContext): Promise<number> {
    return this.withAudit(ctx, async (tx) => {
      const result = await tx.delete(apiAccessTokens).where(lt(apiAccessTokens.expires_at, cutoff))
      return affectedRows(result)
    })
  }

  /**
   * Operational heartbeat (NOT audited — same stance as user_presence): records
   * that the token was used, throttled to one write per minute per token.
   */
  async touch(id: string, tx?: DatabaseTransaction): Promise<void> {
    await this.client(tx)
      .update(apiAccessTokens)
      .set({ last_used_at: sql`CURRENT_TIMESTAMP(3)` })
      .where(
        sql`${apiAccessTokens.id} = ${id} AND (${apiAccessTokens.last_used_at} IS NULL OR ${apiAccessTokens.last_used_at} < CURRENT_TIMESTAMP(3) - INTERVAL 60 SECOND)`
      )
  }
}

export const accessTokenRepository = new AccessTokenRepository()
