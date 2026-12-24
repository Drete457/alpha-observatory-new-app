/**
 * user_presence is operational telemetry, NOT business data — intentionally outside
 * the audit-trigger set (see schema.ts note). The heartbeat is a throttled UPSERT
 * (one write per user per PRESENCE_THROTTLE_MS at most) with last_seen_at stamped by
 * the DB clock (CURRENT_TIMESTAMP(3), UTC) so online detection never trusts the app
 * server's clock. Reads join users+roles and exclude soft-deleted/suspended accounts.
 */
import { and, desc, eq, gte, isNull, ne, sql } from 'drizzle-orm'
import { roles, userPresence, users } from '@/server/db/schema'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

/** A user counts as "online" while their heartbeat is younger than this window. */
export const ONLINE_WINDOW_MINUTES = 5
/** Minimum spacing between heartbeat writes for the same user (per server instance). */
export const PRESENCE_THROTTLE_MS = 60_000

export interface OnlineUser {
  id: string
  full_name: string
  email: string
  role_name: string | null
  image: string | null
  last_seen_at: Date
}

class PresenceRepository extends BaseRepository {
  /** UPSERT heartbeat — DB-clock timestamp, GREATEST keeps it monotonic. */
  async touch(userId: string, tx?: DatabaseTransaction): Promise<void> {
    await this.client(tx)
      .insert(userPresence)
      .values({ user_id: userId, last_seen_at: sql`CURRENT_TIMESTAMP(3)` })
      .onDuplicateKeyUpdate({
        set: {
          last_seen_at: sql`GREATEST(CURRENT_TIMESTAMP(3), ${userPresence.last_seen_at})`,
        },
      })
  }

  /** Non-deleted, non-suspended users with a heartbeat inside the online window. */
  async listOnline(
    windowMinutes = ONLINE_WINDOW_MINUTES,
    tx?: DatabaseTransaction
  ): Promise<OnlineUser[]> {
    // mysql2 executes prepared statements: INTERVAL ? MINUTE is a MariaDB syntax
    // error there, so the clamped integer is inlined (never user strings).
    const minutes = Math.min(Math.max(Math.trunc(windowMinutes), 1), 60)
    return this.client(tx)
      .select({
        id: users.id,
        full_name: users.full_name,
        email: users.email,
        role_name: roles.name,
        image: users.image,
        last_seen_at: userPresence.last_seen_at,
      })
      .from(userPresence)
      .innerJoin(users, eq(userPresence.user_id, users.id))
      .leftJoin(roles, eq(users.role_id, roles.id))
      .where(
        and(
          gte(
            userPresence.last_seen_at,
            sql.raw(`DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${minutes} MINUTE)`)
          ),
          isNull(users.deleted_at),
          ne(users.status, 'suspended')
        )
      )
      .orderBy(desc(userPresence.last_seen_at))
  }
}

export const presenceRepository = new PresenceRepository()
