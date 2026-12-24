import { and, eq } from 'drizzle-orm'
import { activityParticipants } from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { AlreadyExistsError, InvalidStateError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type { ActivityParticipant } from '@/types/activity'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

type ParticipantRow = typeof activityParticipants.$inferSelect

function toParticipant(row: ParticipantRow): ActivityParticipant {
  return { ...row }
}

/** Drizzle/mysql2 error narrowing (errno survives the driver wrapper). */
function mysqlErrorCode(error: unknown): string | undefined {
  const candidate = error as { code?: string; cause?: { code?: string } }
  return candidate?.code ?? candidate?.cause?.code
}

/**
 * uniq_activity_participant → AlreadyExistsError ("already added"); unknown activity or
 * user FKs → InvalidStateError. The service pre-checks both for friendlier messages;
 * these mappings are the race-safe backstops.
 */
function mapWriteError(error: unknown): unknown {
  const code = mysqlErrorCode(error)
  if (code === 'ER_DUP_ENTRY') {
    return new AlreadyExistsError('This user is already a participant of the activity')
  }
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW') {
    return new InvalidStateError('Referenced activity or user id does not exist')
  }
  return error
}

class ActivityParticipantRepository extends BaseRepository {
  /** Roster of an activity, newest first (attended_at is nullable → created_at tieback). */
  async listByActivity(
    activityId: string,
    tx?: DatabaseTransaction
  ): Promise<ActivityParticipant[]> {
    const rows = await this.client(tx)
      .select()
      .from(activityParticipants)
      .where(eq(activityParticipants.activity_id, activityId))
      .orderBy(activityParticipants.created_at, activityParticipants.id)
    return rows.map(toParticipant)
  }

  async findByPair(
    activityId: string,
    userId: string,
    tx?: DatabaseTransaction
  ): Promise<ActivityParticipant | null> {
    const rows = await this.client(tx)
      .select()
      .from(activityParticipants)
      .where(
        and(
          eq(activityParticipants.activity_id, activityId),
          eq(activityParticipants.user_id, userId)
        )
      )
      .limit(1)
    return rows[0] ? toParticipant(rows[0]) : null
  }

  async add(
    input: {
      activity_id: string
      user_id: string
      attended_at?: Date | null
      notes?: string | null
    },
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<ActivityParticipant> {
    const id = generateId()
    const run = async (t: DatabaseTransaction): Promise<ActivityParticipant> => {
      try {
        await t.insert(activityParticipants).values({
          id,
          activity_id: input.activity_id,
          user_id: input.user_id,
          attended_at: input.attended_at ?? null,
          notes: input.notes ?? null,
          added_by_id: ctx.userId,
        })
      } catch (error) {
        throw mapWriteError(error)
      }
      const created = await t
        .select()
        .from(activityParticipants)
        .where(eq(activityParticipants.id, id))
        .limit(1)
      if (!created[0]) throw new Error(`participant insert succeeded but row ${id} not found`)
      return toParticipant(created[0])
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  async remove(
    activityId: string,
    userId: string,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<boolean> {
    const run = async (t: DatabaseTransaction): Promise<boolean> => {
      try {
        const result = await t
          .delete(activityParticipants)
          .where(
            and(
              eq(activityParticipants.activity_id, activityId),
              eq(activityParticipants.user_id, userId)
            )
          )
        return affectedRows(result) === 1
      } catch (error) {
        throw mapWriteError(error)
      }
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  /** User ids already in an activity's roster (form option filtering — batched). */
  async findUserIdsByActivity(activityId: string, tx?: DatabaseTransaction): Promise<string[]> {
    const rows = await this.listByActivity(activityId, tx)
    return rows.map((r) => r.user_id)
  }
}

/** mysql2 result wrapper → affectedRows (Drizzle returns [ResultSetHeader, fields]). */
function affectedRows(result: unknown): number {
  const first = (result as [unknown])[0] as { affectedRows?: number } | undefined
  return first?.affectedRows ?? 0
}

export const activityParticipantRepository = new ActivityParticipantRepository()
