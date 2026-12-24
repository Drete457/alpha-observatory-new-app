import { randomUUID } from 'node:crypto'
import { sql, and, eq, isNull } from 'drizzle-orm'
import { db, type DatabaseTransaction } from '@/server/db/client'
import { accounts, auditLogs, permissions, rolePermissions, roles, users } from '@/server/db/schema'
import { logger } from '@/lib/logger'

export async function getSessionUserStatus(userId: string): Promise<{
  status: 'active' | 'inactive' | 'suspended'
  role_id: string
} | null> {
  const rows = await db
    .select({ status: users.status, role_id: users.role_id })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deleted_at)))
    .limit(1)
  return rows[0] ?? null
}

export async function getPermissionKeysByRoleId(
  roleId: string,
  tx?: DatabaseTransaction
): Promise<string[]> {
  const client = tx ?? db
  const rows = await client
    .select({ key: permissions.key })
    .from(rolePermissions)
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permission_id))
    .where(eq(rolePermissions.role_id, roleId))
  return rows.map((r) => r.key)
}

export async function findUserByEmailIncludingDeleted(email: string): Promise<{
  id: string
  role_id: string
  status: 'active' | 'inactive' | 'suspended'
  full_name: string
  email: string
  image: string | null
  deleted_at: Date | null
} | null> {
  const rows = await db
    .select({
      id: users.id,
      role_id: users.role_id,
      status: users.status,
      full_name: users.full_name,
      email: users.email,
      image: users.image,
      deleted_at: users.deleted_at,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)
  return rows[0] ?? null
}

/** Full session-claim payload for an existing (non-deleted) user, refreshed on every jwt call. */
export async function getSessionClaimsForUser(userId: string): Promise<{
  id: string
  email: string
  full_name: string
  role_id: string
  status: 'active' | 'inactive' | 'suspended'
  image: string | null
  session_version: number
} | null> {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      full_name: users.full_name,
      role_id: users.role_id,
      status: users.status,
      image: users.image,
      session_version: users.session_version,
    })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deleted_at)))
    .limit(1)
  return rows[0] ?? null
}

export async function hasAccountLinkage(
  provider: string,
  providerAccountId: string,
  userId: string
): Promise<boolean> {
  const rows = await db
    .select({ userId: accounts.user_id })
    .from(accounts)
    .where(
      and(
        eq(accounts.provider, provider),
        eq(accounts.provider_account_id, providerAccountId),
        eq(accounts.user_id, userId)
      )
    )
    .limit(1)
  return rows.length > 0
}

export type AccountLinkage = {
  provider: string
  provider_account_id: string
  type: string
  access_token: string | null
  refresh_token: string | null
  expires_at: number | null
  token_type: string | null
  scope: string | null
  id_token: string | null
  session_state: string | null
}

/** Persist/refresh the OAuth linkage for an existing user (token columns refreshed on re-login). */
export async function linkAccount(userId: string, a: AccountLinkage): Promise<void> {
  await db
    .insert(accounts)
    .values({ user_id: userId, ...a })
    .onDuplicateKeyUpdate({
      set: {
        user_id: userId,
        access_token: a.access_token,
        refresh_token: a.refresh_token,
        expires_at: a.expires_at,
        token_type: a.token_type,
        scope: a.scope,
        id_token: a.id_token,
        session_state: a.session_state,
      },
    })
}

export async function getReadRoleId(): Promise<string | null> {
  const rows = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, 'Read')).limit(1)
  return rows[0]?.id ?? null
}

async function setAuditContext(
  tx: DatabaseTransaction,
  ctx: { userId: string | null; ip: string | null; userAgent: string | null }
): Promise<void> {
  await tx.execute(
    sql`SET @audit_user_id = ${ctx.userId}, @audit_ip = ${ctx.ip}, @audit_user_agent = ${ctx.userAgent}`
  )
}

export async function provisionInactiveUser(params: {
  email: string
  fullName: string
  image: string | null
  roleId: string
  ip: string | null
  userAgent: string | null
  account: AccountLinkage
}): Promise<string> {
  const userId = randomUUID()
  const now = new Date()
  await db.transaction(async (tx) => {
    await setAuditContext(tx, { userId: null, ip: params.ip, userAgent: params.userAgent })
    await tx.insert(users).values({
      id: userId,
      full_name: params.fullName,
      email: params.email,
      email_verified: now,
      image: params.image,
      role_id: params.roleId,
      status: 'inactive',
      created_by_id: null,
    })
    await tx.insert(accounts).values({ user_id: userId, ...params.account })
    await tx.insert(auditLogs).values({
      id: randomUUID(),
      action: 'login',
      user_id: userId,
      entity_type: 'session',
      entity_id: userId,
      previous_data: null,
      new_data: { provider: params.account.provider, provisioned: true },
      ip_address: params.ip,
      user_agent: params.userAgent,
    })
  })
  return userId
}

export async function writeAuthAuditRow(params: {
  action: 'login' | 'logout'
  userId: string
  ip: string | null
  userAgent: string | null
  extra?: Record<string, unknown>
}): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await setAuditContext(tx, {
        userId: params.userId,
        ip: params.ip,
        userAgent: params.userAgent,
      })
      await tx.insert(auditLogs).values({
        id: randomUUID(),
        action: params.action,
        user_id: params.userId,
        entity_type: 'session',
        entity_id: params.userId,
        previous_data: null,
        new_data: params.extra ? { ...params.extra } : null,
        ip_address: params.ip,
        user_agent: params.userAgent,
      })
    })
  } catch (error) {
    logger.error('[auth-audit] failed to write audit row', params.action, error)
  }
}
