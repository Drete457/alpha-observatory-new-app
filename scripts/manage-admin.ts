/**
 * Admin management CLI — grant/revoke the Admin role by email, list current admins.
 * Runs under MIGRATION_DATABASE_URL (`app_migrations`), never the runtime user.
 *
 * Usage:
 *   pnpm admin:grant <email>     promote to Admin + status active (creates nothing:
 *                                the account must already exist — first Google login
 *                                auto-provisions it, or approve a public registration)
 *   pnpm admin:revoke <email>    demote to Read (status untouched)
 *   pnpm admin:list              show all Admin-role users
 *
 * Safety (same guarantees as the app's user.service):
 *  - every mutation runs in ONE transaction with the audit context pinned FIRST, so
 *    the users AFTER UPDATE trigger writes an attributed audit row;
 *  - the LAST ACTIVE admin can never be demoted (the system would lose access to
 *    Administration/Logs/Settings);
 *  - emails are normalized (trim + lowercase) exactly like the auth pipeline;
 *  - soft-deleted accounts are never touched.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import { drizzle } from 'drizzle-orm/mysql2'
import { and, eq, isNull, ne, sql } from 'drizzle-orm'
import mysql from 'mysql2/promise'
import { roles, users } from '../src/server/db/schema'
import { SEED_ROLES } from '../src/server/rbac/seed'
import { logger } from '../src/lib/logger'

const ADMIN_ROLE_ID = SEED_ROLES.find((r) => r.name === 'Admin')!.id
const READ_ROLE_ID = SEED_ROLES.find((r) => r.name === 'Read')!.id
const AUDIT_MARKER = 'manage-admin-cli'

function loadEnv(): void {
  const root = process.cwd()
  for (const file of ['.env.local', '.env']) {
    const fullPath = path.join(root, file)
    if (existsSync(fullPath)) dotenv.config({ path: fullPath })
  }
}

function normalizeEmail(raw: string | undefined): string {
  const email = raw?.trim().toLowerCase()
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`invalid email: "${raw ?? ''}"`)
  }
  return email
}

async function main(): Promise<void> {
  loadEnv()
  const url = process.env.MIGRATION_DATABASE_URL
  if (!url) throw new Error('MIGRATION_DATABASE_URL is not set (runs as app_migrations)')

  const [command, rawEmail] = process.argv.slice(2)
  if (!['grant', 'revoke', 'list'].includes(command ?? '')) {
    logger.error('Usage: pnpm admin:grant <email> | pnpm admin:revoke <email> | pnpm admin:list')
    process.exit(1)
  }

  const conn = await mysql.createConnection(url)
  const db = drizzle(conn)

  try {
    if (command === 'list') {
      const admins = await db
        .select({
          email: users.email,
          full_name: users.full_name,
          status: users.status,
          deleted_at: users.deleted_at,
        })
        .from(users)
        .where(eq(users.role_id, ADMIN_ROLE_ID))
      for (const a of admins) {
        logger.info(
          `[admin] ${a.email} (${a.full_name}) status=${a.status}` +
            (a.deleted_at ? ' [SOFT-DELETED]' : '')
        )
      }
      logger.info(`[admin] ${admins.length} Admin-role account(s)`)
      return
    }

    const email = normalizeEmail(rawEmail)

    await db.transaction(async (tx) => {
      // Audit context FIRST on the pinned connection (machine actor, like seed/migration).
      await tx.execute(
        sql`SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = ${AUDIT_MARKER}`
      )

      const found = await tx
        .select({ id: users.id, role_id: users.role_id, status: users.status })
        .from(users)
        .where(and(eq(users.email, email), isNull(users.deleted_at)))
        .limit(1)
      const user = found[0]
      if (!user) {
        throw new Error(
          `no active account for "${email}" — the person must log in with Google once ` +
            '(auto-provisioned as inactive) or be approved via the Approvals module first'
        )
      }

      if (command === 'grant') {
        if (user.role_id === ADMIN_ROLE_ID && user.status === 'active') {
          logger.info(`[admin] ${email} is already an active Admin — nothing to do`)
          return
        }
        await tx
          .update(users)
          .set({ role_id: ADMIN_ROLE_ID, status: 'active' })
          .where(eq(users.id, user.id))
        logger.info(`[admin] GRANTED: ${email} → Admin + active (audited)`)
        return
      }

      // revoke
      if (user.role_id !== ADMIN_ROLE_ID) {
        logger.info(`[admin] ${email} is not an Admin — nothing to do`)
        return
      }
      if (user.status === 'active') {
        const others = await tx
          .select({ id: users.id })
          .from(users)
          .innerJoin(roles, eq(roles.id, users.role_id))
          .where(
            and(
              eq(roles.name, 'Admin'),
              eq(users.status, 'active'),
              isNull(users.deleted_at),
              ne(users.id, user.id)
            )
          )
          .limit(1)
        if (others.length === 0) {
          throw new Error(
            `refusing to demote ${email}: this is the LAST ACTIVE admin. ` +
              'Grant Admin to another account first (pnpm admin:grant <other-email>).'
          )
        }
      }
      await tx.update(users).set({ role_id: READ_ROLE_ID }).where(eq(users.id, user.id))
      logger.info(`[admin] REVOKED: ${email} → Read (status kept; audited)`)
    })
  } finally {
    await conn.end()
  }
}

main().catch((error) => {
  logger.error(`[admin] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
