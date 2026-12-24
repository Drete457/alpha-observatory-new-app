import { eq, sql } from 'drizzle-orm'
import { activities, activityTypes } from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { AlreadyExistsError, InvalidStateError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type { ActivityType, ActivityTypeWithUsage, CreateActivityTypeInput } from '@/types/activity'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

type ActivityTypeRow = typeof activityTypes.$inferSelect

export type ActivityTypeUpdatePatch = {
  name?: string
  description?: string | null
  is_active?: boolean
}

function toActivityType(row: ActivityTypeRow): ActivityType {
  return { ...row }
}

/** Drizzle/mysql2 error narrowing (errno survives the driver wrapper). */
function mysqlErrorCode(error: unknown): string | undefined {
  const candidate = error as { code?: string; cause?: { code?: string } }
  return candidate?.code ?? candidate?.cause?.code
}

/** uniq_activity_types_name → AlreadyExistsError; RESTRICT FK → InvalidStateError. */
function mapWriteError(error: unknown): unknown {
  const code = mysqlErrorCode(error)
  if (code === 'ER_DUP_ENTRY') {
    return new AlreadyExistsError('An activity type with this name already exists')
  }
  if (code === 'ER_ROW_IS_REFERENCED_2') {
    return new InvalidStateError(
      'This activity type is used by existing activities. Delete or reassign them first.'
    )
  }
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW') {
    return new InvalidStateError('Referenced user id does not exist')
  }
  return error
}

/** List projection: entity + the number of activity rows referencing the type. */
const listProjection = {
  id: activityTypes.id,
  name: activityTypes.name,
  description: activityTypes.description,
  is_active: activityTypes.is_active,
  created_at: activityTypes.created_at,
  created_by_id: activityTypes.created_by_id,
  activities_count: sql<number>`COUNT(${activities.id})`,
}

class ActivityTypeRepository extends BaseRepository {
  async findById(id: string, tx?: DatabaseTransaction): Promise<ActivityType | null> {
    const rows = await this.client(tx)
      .select()
      .from(activityTypes)
      .where(eq(activityTypes.id, id))
      .limit(1)
    return rows[0] ? toActivityType(rows[0]) : null
  }

  /** Duplicate pre-check (uniq_activity_types_name is the race-safe backstop). */
  async findByName(name: string, tx?: DatabaseTransaction): Promise<ActivityType | null> {
    const rows = await this.client(tx)
      .select()
      .from(activityTypes)
      .where(eq(activityTypes.name, name))
      .limit(1)
    return rows[0] ? toActivityType(rows[0]) : null
  }

  /**
   * Full catalog (small by design) with per-type usage counts. The count includes
   * soft-deleted activities — they still hold the RESTRICT FK, so the number is the
   * honest delete-protection signal for the admin UI.
   */
  async list(includeInactive = true, tx?: DatabaseTransaction): Promise<ActivityTypeWithUsage[]> {
    const where = includeInactive ? undefined : eq(activityTypes.is_active, true)
    const rows = await this.client(tx)
      .select(listProjection)
      .from(activityTypes)
      .leftJoin(activities, eq(activities.activity_type_id, activityTypes.id))
      .where(where)
      .groupBy(activityTypes.id)
      .orderBy(activityTypes.name)
    return rows.map((r) => ({ ...r, activities_count: Number(r.activities_count) }))
  }

  async create(
    data: CreateActivityTypeInput,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<ActivityType> {
    const id = generateId()
    const run = async (t: DatabaseTransaction): Promise<ActivityType> => {
      try {
        await t.insert(activityTypes).values({
          id,
          name: data.name,
          description: data.description ?? null,
          is_active: data.is_active ?? true,
          created_by_id: ctx.userId,
        })
      } catch (error) {
        throw mapWriteError(error)
      }
      const created = await t.select().from(activityTypes).where(eq(activityTypes.id, id)).limit(1)
      if (!created[0]) throw new Error(`activity type insert succeeded but row ${id} not found`)
      return toActivityType(created[0])
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  /** Audited partial update; `created_*` are immutable here. */
  async update(
    id: string,
    data: ActivityTypeUpdatePatch,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<ActivityType | null> {
    const run = async (t: DatabaseTransaction): Promise<ActivityType | null> => {
      const set: Record<string, unknown> = {}
      if (data.name !== undefined) set.name = data.name
      if (data.description !== undefined) set.description = data.description
      if (data.is_active !== undefined) set.is_active = data.is_active

      if (Object.keys(set).length > 0) {
        try {
          await t.update(activityTypes).set(set).where(eq(activityTypes.id, id))
        } catch (error) {
          throw mapWriteError(error)
        }
      }
      const rows = await t.select().from(activityTypes).where(eq(activityTypes.id, id)).limit(1)
      return rows[0] ? toActivityType(rows[0]) : null
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  async remove(id: string, ctx: AuditContext, tx?: DatabaseTransaction): Promise<boolean> {
    const run = async (t: DatabaseTransaction): Promise<boolean> => {
      try {
        const result = await t.delete(activityTypes).where(eq(activityTypes.id, id))
        return affectedRows(result) === 1
      } catch (error) {
        throw mapWriteError(error)
      }
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }
}

/** mysql2 result wrapper → affectedRows (Drizzle returns [ResultSetHeader, fields]). */
function affectedRows(result: unknown): number {
  const first = (result as [unknown])[0] as { affectedRows?: number } | undefined
  return first?.affectedRows ?? 0
}

export const activityTypeRepository = new ActivityTypeRepository()
