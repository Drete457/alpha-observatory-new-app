import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { alias as drizzleAlias } from 'drizzle-orm/mysql-core'
import {
  activities,
  activityParticipants,
  activityTypes,
  roles,
  settingsCountries,
  userSocial,
  users,
} from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { AlreadyExistsError, InvalidStateError } from '@/lib/errors'
import { buildPaginatedResponse } from '@/lib/pagination'
import type { AuditContext } from '@/server/services/audit.service'
import type { PaginatedResponse, PaginationParams } from '@/types/api'
import type { CreateUserInput, UpdateUserInput, User, UserFilters } from '@/types/user'
import type { SocialEntry, UserSocialEntry } from '@/types/social'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

export type UserUpdatePatch = {
  [K in keyof Omit<UpdateUserInput, 'id'>]?: Omit<UpdateUserInput, 'id'>[K] | null
} & {
  image?: string | null
}

type UserRow = typeof users.$inferSelect

function toUser(row: UserRow): User {
  return {
    ...row,
    // JSON column: schema infers unknown — normalize to the contract's string[] | null.
    media_contacted: Array.isArray(row.media_contacted) ? (row.media_contacted as string[]) : null,
  }
}

/** Escape LIKE wildcards so user search terms match literally. */
function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

function parseDateFilter(value: string | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Drizzle/mysql2 error narrowing (errno survives the driver wrapper). */
function mysqlErrorCode(error: unknown): string | undefined {
  const candidate = error as { code?: string; cause?: { code?: string } }
  return candidate?.code ?? candidate?.cause?.code
}

function mapUserWriteError(error: unknown): unknown {
  const code = mysqlErrorCode(error)
  if (code === 'ER_DUP_ENTRY') {
    return new AlreadyExistsError('A user with this email already exists')
  }
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW') {
    return new InvalidStateError('Referenced role, country or user id does not exist')
  }
  return error
}

class UserRepository extends BaseRepository {
  async findById(id: string, tx?: DatabaseTransaction): Promise<User | null> {
    const rows = await this.client(tx)
      .select()
      .from(users)
      .where(and(eq(users.id, id), isNull(users.deleted_at)))
      .limit(1)
    return rows[0] ? toUser(rows[0]) : null
  }

  async findByIdWithDeleted(id: string, tx?: DatabaseTransaction): Promise<User | null> {
    const rows = await this.client(tx).select().from(users).where(eq(users.id, id)).limit(1)
    return rows[0] ? toUser(rows[0]) : null
  }

  async findByEmail(email: string, tx?: DatabaseTransaction): Promise<User | null> {
    const rows = await this.client(tx)
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deleted_at)))
      .limit(1)
    return rows[0] ? toUser(rows[0]) : null
  }

  async findAll(
    filters: UserFilters = {},
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<User>> {
    return this.queryPage(filters, pagination, false, tx)
  }

  /**
   * Public "contacted by" picker source. ONLY { id, full_name } of ACTIVE,
   * non-deleted users — never emails or any other column reaches the anonymous
   * registration page. Cursor pagination by id (same opaque-cursor contract as
   * findAll); the LIKE term is wildcard-escaped and length-capped by the caller.
   */
  async searchActiveCollaborators(
    term: string,
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<{ id: string; full_name: string }>> {
    const { limit, cursor } = this.pagination(pagination)
    const conditions: SQL[] = [isNull(users.deleted_at), eq(users.status, 'active')]
    if (term) conditions.push(like(users.full_name, `%${escapeLike(term)}%`))
    if (cursor) conditions.push(gt(users.id, cursor))

    const rows = await this.client(tx)
      .select({ id: users.id, full_name: users.full_name })
      .from(users)
      .where(and(...conditions))
      .orderBy(users.id)
      .limit(limit + 1)

    return buildPaginatedResponse(rows, { limit, cursor })
  }

  /** Existence check for public references: ACTIVE + not soft-deleted only. */
  async isActiveCollaborator(id: string, tx?: DatabaseTransaction): Promise<boolean> {
    const rows = await this.client(tx)
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, id), isNull(users.deleted_at), eq(users.status, 'active')))
      .limit(1)
    return rows.length > 0
  }

  async findAllWithDeleted(
    filters: UserFilters = {},
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<User>> {
    return this.queryPage(filters, pagination, true, tx)
  }

  private async queryPage(
    filters: UserFilters,
    pagination: PaginationParams,
    includeDeleted: boolean,
    tx: DatabaseTransaction | undefined
  ): Promise<PaginatedResponse<User>> {
    const { limit, cursor } = this.pagination(pagination)
    const conditions: SQL[] = []

    if (!includeDeleted) conditions.push(isNull(users.deleted_at))
    if (filters.status) conditions.push(eq(users.status, filters.status))
    if (filters.role_id) conditions.push(eq(users.role_id, filters.role_id))
    if (filters.country_id) conditions.push(eq(users.country_id, filters.country_id))
    if (filters.contact_type) conditions.push(eq(users.contact_type, filters.contact_type))
    if (filters.gender) conditions.push(eq(users.gender, filters.gender))
    if (filters.group_age) conditions.push(eq(users.group_age, filters.group_age))

    if (filters.search) {
      const pattern = `%${escapeLike(filters.search)}%`
      conditions.push(or(like(users.full_name, pattern), like(users.email, pattern))!)
    }

    const after = parseDateFilter(filters.created_after)
    if (after) conditions.push(gt(users.created_at, after))
    const before = parseDateFilter(filters.created_before)
    if (before) conditions.push(lt(users.created_at, before))

    if (cursor) conditions.push(gt(users.id, cursor))

    const where = conditions.length > 0 ? and(...conditions) : undefined

    const rows = await this.client(tx)
      .select()
      .from(users)
      .where(where)
      .orderBy(users.id)
      .limit(limit + 1)

    return buildPaginatedResponse(rows.map(toUser), { limit, cursor })
  }

  async create(data: CreateUserInput, ctx: AuditContext, tx?: DatabaseTransaction): Promise<User> {
    const id = generateId()
    const insert = async (t: DatabaseTransaction): Promise<User> => {
      try {
        await t.insert(users).values({
          id,
          full_name: data.full_name,
          email: data.email,
          followed_by_id: data.followed_by_id ?? null,
          country_id: data.country_id ?? null,
          local_hour: data.local_hour ?? null,
          media_contacted: data.media_contacted ?? null,
          first_activity_date: data.first_activity_date ? new Date(data.first_activity_date) : null,
          contacted_by_id: data.contacted_by_id ?? null,
          gender: data.gender ?? null,
          group_age: data.group_age ?? null,
          occupation: data.occupation ?? null,
          contact_type: data.contact_type ?? null,
          role_id: data.role_id,
          status: data.status ?? 'active',
          created_by_id: ctx.userId,
        })
      } catch (error) {
        throw mapUserWriteError(error)
      }
      const created = await t.select().from(users).where(eq(users.id, id)).limit(1)
      if (!created[0]) throw new Error(`user insert succeeded but row ${id} not found`)
      if (data.social?.length) {
        await this.replaceSocial(id, data.social, t)
      }
      return toUser(created[0])
    }
    return tx ? insert(tx) : this.withAudit(ctx, insert)
  }

  // ---------------------------------------------------------------------------
  // user_social (platform = durable NAME snapshot; rows are NOT audited by
  // triggers — same stance as user_media; the parent users row update IS audited)
  // ---------------------------------------------------------------------------

  async listSocialForUsers(
    userIds: string[],
    tx?: DatabaseTransaction
  ): Promise<Array<UserSocialEntry & { user_id: string }>> {
    if (userIds.length === 0) return []
    const rows = await this.client(tx)
      .select({
        id: userSocial.id,
        user_id: userSocial.user_id,
        platform: userSocial.platform,
        handle: userSocial.handle,
      })
      .from(userSocial)
      .where(inArray(userSocial.user_id, userIds))
      .orderBy(userSocial.platform)
    return rows.map((r) => ({ ...r, handle: r.handle ?? '' }))
  }

  /**
   * Full replacement of a user's social entries inside the caller's transaction
   * (delete-then-insert keeps the (user, platform) set exactly equal to the input;
   * entries arrive normalized — non-blank handles, deduped platforms).
   */
  async replaceSocial(
    userId: string,
    entries: SocialEntry[],
    tx: DatabaseTransaction
  ): Promise<void> {
    await tx.delete(userSocial).where(eq(userSocial.user_id, userId))
    if (entries.length === 0) return
    await tx.insert(userSocial).values(
      entries.map((entry) => ({
        id: generateId(),
        user_id: userId,
        platform: entry.platform,
        handle: entry.handle,
      }))
    )
  }

  /** Audited partial update. `created_by_id`/`deleted_*` are not writable here. */
  async update(
    id: string,
    data: UserUpdatePatch,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<User | null> {
    const run = async (t: DatabaseTransaction): Promise<User | null> => {
      // user_social lives in its own table — replace it in the SAME tx, never in `set`.
      if (data.social !== undefined) {
        await this.replaceSocial(id, data.social ?? [], t)
      }
      const set: Record<string, unknown> = {}
      if (data.full_name !== undefined) set.full_name = data.full_name
      if (data.email !== undefined) set.email = data.email
      if (data.followed_by_id !== undefined) set.followed_by_id = data.followed_by_id
      if (data.country_id !== undefined) set.country_id = data.country_id
      if (data.local_hour !== undefined) set.local_hour = data.local_hour
      if (data.media_contacted !== undefined) set.media_contacted = data.media_contacted
      if (data.first_activity_date !== undefined) {
        set.first_activity_date = data.first_activity_date
          ? new Date(data.first_activity_date)
          : null
      }
      if (data.contacted_by_id !== undefined) set.contacted_by_id = data.contacted_by_id
      if (data.gender !== undefined) set.gender = data.gender
      if (data.group_age !== undefined) set.group_age = data.group_age
      if (data.occupation !== undefined) set.occupation = data.occupation
      if (data.contact_type !== undefined) set.contact_type = data.contact_type
      if (data.role_id !== undefined) set.role_id = data.role_id
      if (data.status !== undefined) set.status = data.status
      if (data.image !== undefined) set.image = data.image
      // updated_at is maintained by the DB (CURRENT_TIMESTAMP(3) ON UPDATE) — do not set.

      if (Object.keys(set).length > 0 || data.social !== undefined) {
        try {
          // updated_at is bumped explicitly when ONLY social entries changed, so the
          // audited users snapshot still records the mutation.
          await t
            .update(users)
            .set(Object.keys(set).length > 0 ? set : { updated_at: new Date() })
            .where(eq(users.id, id))
        } catch (error) {
          throw mapUserWriteError(error)
        }
      }
      const rows = await t
        .select()
        .from(users)
        .where(and(eq(users.id, id), isNull(users.deleted_at)))
        .limit(1)
      return rows[0] ? toUser(rows[0]) : null
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  /**
   * Audited update with an in-transaction validation callback:
   * the guard runs AFTER the audit context is pinned and BEFORE the write, inside the
   * SAME transaction — callers lock the affected invariant rows (FOR UPDATE) in the
   * guard so count-then-write can never race a concurrent mutation.
   */
  async updateGuarded(
    id: string,
    data: UserUpdatePatch,
    ctx: AuditContext,
    guard: (tx: DatabaseTransaction) => Promise<void>
  ): Promise<User | null> {
    return this.withAudit(ctx, async (tx) => {
      await guard(tx)
      return this.update(id, data, ctx, tx)
    })
  }

  /** softDelete with the same in-transaction guard contract (last-active-admin). */
  async softDeleteGuarded(
    id: string,
    deletedBy: string,
    ctx: AuditContext,
    guard: (tx: DatabaseTransaction) => Promise<void>
  ): Promise<boolean> {
    return this.withAudit(ctx, async (tx) => {
      await guard(tx)
      return this.softDelete(id, deletedBy, ctx, tx)
    })
  }

  /**
   * Lock ALL active (non-deleted) holders of a role inside the caller's transaction
   * and return the count. SELECT … FOR UPDATE serializes concurrent demotions/
   * deletions: the second transaction waits, then re-counts the COMMITTED state.
   */
  async lockActiveRoleHolderCount(roleId: string, tx: DatabaseTransaction): Promise<number> {
    const result = await tx.execute(
      sql`SELECT \`id\` FROM \`users\` WHERE \`role_id\` = ${roleId} AND \`status\` = 'active' AND \`deleted_at\` IS NULL FOR UPDATE`
    )
    const rows = (result as unknown as [Array<{ id: string }>])[0]
    return rows.length
  }

  /**
   * "Sign out everywhere": bump users.session_version so every
   * previously issued JWT fails the jwt-callback version check. Audited by the
   * existing users update trigger (the column is part of the row snapshot).
   */
  async bumpSessionVersion(id: string, ctx: AuditContext): Promise<boolean> {
    return this.withAudit(ctx, async (tx) => {
      const result = await tx
        .update(users)
        .set({ session_version: sql`${users.session_version} + 1` })
        .where(and(eq(users.id, id), isNull(users.deleted_at)))
      return affectedRows(result) === 1
    })
  }

  async softDelete(
    id: string,
    deletedBy: string,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<boolean> {
    const run = async (t: DatabaseTransaction): Promise<boolean> => {
      const result = await t
        .update(users)
        .set({ deleted_at: new Date(), deleted_by_id: deletedBy })
        .where(and(eq(users.id, id), isNull(users.deleted_at)))
      return affectedRows(result) === 1
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  /** Restore a soft-deleted user (only touches rows that ARE deleted). Audited. */
  async restore(id: string, ctx: AuditContext, tx?: DatabaseTransaction): Promise<boolean> {
    const run = async (t: DatabaseTransaction): Promise<boolean> => {
      const result = await t
        .update(users)
        .set({ deleted_at: null, deleted_by_id: null })
        .where(and(eq(users.id, id), isNotNull(users.deleted_at)))
      return affectedRows(result) === 1
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  async findRolesByIds(ids: string[], tx?: DatabaseTransaction) {
    if (ids.length === 0) return []
    const rows = await this.client(tx)
      .select({ id: roles.id, name: roles.name })
      .from(roles)
      .where(inArray(roles.id, ids))
    return rows
  }

  async findUsersByIds(ids: string[], tx?: DatabaseTransaction) {
    if (ids.length === 0) return []
    const rows = await this.client(tx)
      .select({ id: users.id, full_name: users.full_name, email: users.email })
      .from(users)
      .where(inArray(users.id, ids))
    return rows
  }

  async findCountriesByIds(ids: string[], tx?: DatabaseTransaction) {
    if (ids.length === 0) return []
    const rows = await this.client(tx)
      .select({
        id: settingsCountries.id,
        name: settingsCountries.name,
        code: settingsCountries.code,
      })
      .from(settingsCountries)
      .where(inArray(settingsCountries.id, ids))
    return rows
  }

  /** Single FK existence probe for form-option validation (unknown id → friendly error). */
  async countryExists(id: string, tx?: DatabaseTransaction): Promise<boolean> {
    const rows = await this.client(tx)
      .select({ id: settingsCountries.id })
      .from(settingsCountries)
      .where(eq(settingsCountries.id, id))
      .limit(1)
    return rows.length > 0
  }

  async listActiveCountries(tx?: DatabaseTransaction) {
    const rows = await this.client(tx)
      .select({
        id: settingsCountries.id,
        name: settingsCountries.name,
        code: settingsCountries.code,
      })
      .from(settingsCountries)
      .where(eq(settingsCountries.is_active, true))
      .orderBy(settingsCountries.name)
    return rows
  }

  async listForExport(filters: UserFilters = {}, tx?: DatabaseTransaction) {
    const followedBy = drizzleAlias(users, 'followed_by')
    const contactedBy = drizzleAlias(users, 'contacted_by')

    const conditions: SQL[] = []
    if (filters.status) conditions.push(eq(users.status, filters.status))
    if (filters.role_id) conditions.push(eq(users.role_id, filters.role_id))
    if (filters.country_id) conditions.push(eq(users.country_id, filters.country_id))
    if (filters.contact_type) conditions.push(eq(users.contact_type, filters.contact_type))
    if (filters.gender) conditions.push(eq(users.gender, filters.gender))
    if (filters.group_age) conditions.push(eq(users.group_age, filters.group_age))
    if (filters.search) {
      const pattern = `%${escapeLike(filters.search)}%`
      conditions.push(or(like(users.full_name, pattern), like(users.email, pattern))!)
    }
    const after = parseDateFilter(filters.created_after)
    if (after) conditions.push(gt(users.created_at, after))
    const before = parseDateFilter(filters.created_before)
    if (before) conditions.push(lt(users.created_at, before))
    conditions.push(isNull(users.deleted_at))

    const rows = await this.client(tx)
      .select({
        id: users.id,
        full_name: users.full_name,
        email: users.email,
        followed_by_name: followedBy.full_name,
        country_name: settingsCountries.name,
        local_hour: users.local_hour,
        media_contacted: users.media_contacted,
        first_activity_date: users.first_activity_date,
        contacted_by_name: contactedBy.full_name,
        gender: users.gender,
        group_age: users.group_age,
        occupation: users.occupation,
        contact_type: users.contact_type,
        role_name: roles.name,
        status: users.status,
      })
      .from(users)
      .leftJoin(followedBy, eq(followedBy.id, users.followed_by_id))
      .leftJoin(contactedBy, eq(contactedBy.id, users.contacted_by_id))
      .leftJoin(settingsCountries, eq(settingsCountries.id, users.country_id))
      .innerJoin(roles, eq(roles.id, users.role_id))
      .where(and(...conditions))
      .orderBy(users.full_name, users.id)
    return rows
  }

  async listParticipations(
    filters: UserFilters = {},
    window: { from?: string; to?: string } = {},
    tx?: DatabaseTransaction
  ) {
    const conditions: SQL[] = [isNull(users.deleted_at)]
    if (filters.status) conditions.push(eq(users.status, filters.status))
    if (filters.role_id) conditions.push(eq(users.role_id, filters.role_id))
    if (filters.country_id) conditions.push(eq(users.country_id, filters.country_id))
    if (filters.search) {
      const pattern = `%${escapeLike(filters.search)}%`
      conditions.push(or(like(users.full_name, pattern), like(users.email, pattern))!)
    }
    const from = parseDateFilter(window.from)
    if (from) conditions.push(gte(activities.activity_date, from))
    const to = parseDateFilter(window.to)
    if (to) conditions.push(lte(activities.activity_date, to))

    const rows = await this.client(tx)
      .select({
        user_id: users.id,
        activity_type_name: activityTypes.name,
        activity_date: activities.activity_date,
        activity_title: activities.title,
        attended_at: activityParticipants.attended_at,
        participation_notes: activityParticipants.notes,
      })
      .from(activityParticipants)
      .innerJoin(users, eq(users.id, activityParticipants.user_id))
      .innerJoin(activities, eq(activities.id, activityParticipants.activity_id))
      .innerJoin(activityTypes, eq(activityTypes.id, activities.activity_type_id))
      .where(and(...conditions, isNull(activities.deleted_at)))
      .orderBy(users.full_name, activities.activity_date)
    return rows
  }
}

/** mysql2 result wrapper → affectedRows (Drizzle returns [ResultSetHeader, fields]). */
function affectedRows(result: unknown): number {
  const first = (result as [unknown])[0] as { affectedRows?: number } | undefined
  return first?.affectedRows ?? 0
}

export const userRepository = new UserRepository()
