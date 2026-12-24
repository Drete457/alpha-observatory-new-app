import { and, eq, gt, inArray, like, or, type SQL } from 'drizzle-orm'
import { pendingRegistrations, users } from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { AlreadyExistsError, InvalidStateError, NotFoundError } from '@/lib/errors'
import { buildPaginatedResponse } from '@/lib/pagination'
import type { AuditContext } from '@/server/services/audit.service'
import type { PaginatedResponse, PaginationParams } from '@/types/api'
import type { User } from '@/types/user'
import type { PendingRegistration, PendingFilters } from '@/types/pending-registration'
import type { SocialEntry } from '@/types/social'
import { BaseRepository, type DatabaseTransaction } from './base.repository'
import { userRepository } from './user.repository'

/** Insert payload: normalized schema fields + server-derived request metadata. */
export interface CreatePendingRegistrationData {
  full_name: string
  email: string
  followed_by_id?: string | undefined
  country_id?: string | undefined
  local_hour?: string | undefined
  media_contacted?: string[] | undefined
  /** Normalized [{platform, handle}] (non-blank handles only, deduped platforms). */
  social?: SocialEntry[] | undefined
  first_activity_date?: string | undefined
  contacted_by_id?: string | undefined
  gender?: 'male' | 'female' | 'other' | 'prefer_not_to_say' | null | undefined
  group_age?: '18-25' | '26-35' | '36-50' | '50+' | null | undefined
  occupation?: string | undefined
  contact_type?: 'volunteer' | 'beneficiary' | 'partner' | 'other' | null | undefined
  role_id?: string | undefined
  ip_address?: string | null
  user_agent?: string | null
}

type PendingRow = typeof pendingRegistrations.$inferSelect

function toPendingRegistration(row: PendingRow): PendingRegistration {
  // `pending_email` is a DB-internal STORED generated column — drop it from the entity.
  const { pending_email, media_contacted, social, ...rest } = row
  void pending_email
  return {
    ...rest,
    media_contacted: Array.isArray(media_contacted) ? (media_contacted as string[]) : null,
    social: Array.isArray(social) ? (social as SocialEntry[]) : null,
  }
}

/** Drizzle/mysql2 error narrowing (errno survives the driver wrapper). */
function mysqlErrorCode(error: unknown): string | undefined {
  const candidate = error as { code?: string; cause?: { code?: string } }
  return candidate?.code ?? candidate?.cause?.code
}

function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

class PendingRegistrationRepository extends BaseRepository {
  async findById(id: string, tx?: DatabaseTransaction): Promise<PendingRegistration | null> {
    const rows = await this.client(tx)
      .select()
      .from(pendingRegistrations)
      .where(eq(pendingRegistrations.id, id))
      .limit(1)
    return rows[0] ? toPendingRegistration(rows[0]) : null
  }

  async findPendingByEmail(
    email: string,
    tx?: DatabaseTransaction
  ): Promise<PendingRegistration | null> {
    const rows = await this.client(tx)
      .select()
      .from(pendingRegistrations)
      .where(and(eq(pendingRegistrations.email, email), eq(pendingRegistrations.status, 'pending')))
      .limit(1)
    return rows[0] ? toPendingRegistration(rows[0]) : null
  }

  async create(
    data: CreatePendingRegistrationData,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<PendingRegistration> {
    const id = generateId()
    const insert = async (t: DatabaseTransaction): Promise<PendingRegistration> => {
      try {
        await t.insert(pendingRegistrations).values({
          id,
          full_name: data.full_name,
          email: data.email,
          followed_by_id: data.followed_by_id ?? null,
          country_id: data.country_id ?? null,
          local_hour: data.local_hour ?? null,
          media_contacted: data.media_contacted ?? null,
          social: data.social?.length ? data.social : null,
          first_activity_date: data.first_activity_date ? new Date(data.first_activity_date) : null,
          contacted_by_id: data.contacted_by_id ?? null,
          gender: data.gender ?? null,
          group_age: data.group_age ?? null,
          occupation: data.occupation ?? null,
          contact_type: data.contact_type ?? null,
          role_id: data.role_id ?? null,
          status: 'pending',
          ip_address: data.ip_address ?? null,
          user_agent: data.user_agent ?? null,
        })
      } catch (error) {
        const code = mysqlErrorCode(error)
        if (code === 'ER_DUP_ENTRY') {
          throw new AlreadyExistsError('A pending registration with this email already exists')
        }
        throw error
      }
      const created = await t
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.id, id))
        .limit(1)
      if (!created[0])
        throw new Error(`pending registration insert succeeded but row ${id} not found`)
      return toPendingRegistration(created[0])
    }
    return tx ? insert(tx) : this.withAudit(ctx, insert)
  }

  async findPendingPage(
    filters: PendingFilters = {},
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<PendingRegistration>> {
    const { limit, cursor } = this.pagination(pagination)
    const conditions: SQL[] = [eq(pendingRegistrations.status, 'pending')]

    if (filters.search) {
      const pattern = `%${escapeLike(filters.search)}%`
      conditions.push(
        or(
          like(pendingRegistrations.full_name, pattern),
          like(pendingRegistrations.email, pattern)
        )!
      )
    }
    if (cursor) conditions.push(gt(pendingRegistrations.id, cursor))

    const rows = await this.client(tx)
      .select()
      .from(pendingRegistrations)
      .where(and(...conditions))
      .orderBy(pendingRegistrations.id)
      .limit(limit + 1)

    return buildPaginatedResponse(rows.map(toPendingRegistration), { limit, cursor })
  }

  async approve(
    id: string,
    input: {
      reviewNotes: string | null
      actorUserId: string
      /** Fully built new-user payload (role/status resolved by the service layer). */
      user: import('@/types/user').CreateUserInput
    },
    ctx: AuditContext
  ): Promise<{ user: User; pending: PendingRegistration }> {
    return this.withAudit(ctx, async (t) => {
      const existing = await this.findById(id, t)
      if (!existing) throw new NotFoundError('Registration not found')
      if (existing.status !== 'pending') {
        throw new InvalidStateError('Registration has already been reviewed')
      }

      // created_by_id is stamped by userRepository.create from ctx.userId (= reviewer).
      const created = await userRepository.create(input.user, ctx, t)

      const [result] = await t
        .update(pendingRegistrations)
        .set({
          status: 'approved',
          reviewed_by_id: input.actorUserId,
          reviewed_at: new Date(),
          review_notes: input.reviewNotes,
          promoted_to_user_id: created.id,
        })
        .where(and(eq(pendingRegistrations.id, id), eq(pendingRegistrations.status, 'pending')))

      if (affectedRows(result) === 0) {
        // Lost a race with another reviewer after our read — undo the user insert too.
        throw new InvalidStateError('Registration has already been reviewed')
      }

      const pending = await this.findById(id, t)
      if (!pending) throw new Error(`approve: pending row ${id} disappeared mid-transaction`)
      return { user: created, pending }
    })
  }

  async reject(
    id: string,
    input: { reviewNotes: string; actorUserId: string },
    ctx: AuditContext
  ): Promise<PendingRegistration> {
    return this.withAudit(ctx, async (t) => {
      const existing = await this.findById(id, t)
      if (!existing) throw new NotFoundError('Registration not found')
      if (existing.status !== 'pending') {
        throw new InvalidStateError('Registration has already been reviewed')
      }

      const [result] = await t
        .update(pendingRegistrations)
        .set({
          status: 'rejected',
          reviewed_by_id: input.actorUserId,
          reviewed_at: new Date(),
          review_notes: input.reviewNotes,
        })
        .where(and(eq(pendingRegistrations.id, id), eq(pendingRegistrations.status, 'pending')))

      if (affectedRows(result) === 0) {
        throw new InvalidStateError('Registration has already been reviewed')
      }

      const pending = await this.findById(id, t)
      if (!pending) throw new Error(`reject: pending row ${id} disappeared mid-transaction`)
      return pending
    })
  }

  async findEmailsWithUserRows(emails: string[]): Promise<Set<string>> {
    if (emails.length === 0) return new Set()
    const rows = await this.client()
      .selectDistinct({ email: users.email })
      .from(users)
      .where(inArray(users.email, emails))
    return new Set(rows.map((r) => r.email))
  }
}

/** mysql2/driver update results expose affectedRows; narrowed without importing types. */
function affectedRows(result: unknown): number {
  const candidate = result as { affectedRows?: number } | [{ affectedRows?: number }]
  const first = Array.isArray(candidate) ? candidate[0] : candidate
  return first?.affectedRows ?? 0
}

export const pendingRegistrationRepository = new PendingRegistrationRepository()
