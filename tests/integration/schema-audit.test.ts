/**
 * Runs against the local app_db container and is skipped (not failed) when
 * DATABASE_URL cannot be resolved. Everything that mutates runs inside a single
 * transaction on one pinned mysql2 connection and is rolled back, so the suite
 * is idempotent and leaves no rows behind.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'

function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const root = process.cwd()
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (!existsSync(fullPath)) continue
    const parsed = dotenv.parse(readFileSync(fullPath))
    if (parsed.DATABASE_URL) return parsed.DATABASE_URL
  }
  return undefined
}

const databaseUrl = resolveDatabaseUrl()

interface Row {
  [column: string]: unknown
}

const ids = {
  role: '11111111-1111-4111-8111-111111111111',
  performer: '22222222-2222-4222-8222-222222222222',
  subject: '33333333-3333-4333-8333-333333333333',
  approved: '44444444-4444-4444-8444-444444444444',
  rejected: '55555555-5555-4555-8555-555555555555',
  dupA: '66666666-6666-4666-8666-666666666666',
  dupB: '88888888-8888-4888-8888-888888888888',
} as const

describe.skipIf(!databaseUrl)('schema & audit contract (live app_db, Step 4)', () => {
  let conn: mysql.Connection

  beforeAll(async () => {
    conn = await mysql.createConnection({
      uri: databaseUrl,
      multipleStatements: false,
    })
  })

  afterAll(async () => {
    await conn?.end()
  })

  async function rows(sql: string): Promise<Row[]> {
    const [result] = await conn.query(sql)
    return result as Row[]
  }

  describe('structure', () => {
    it('has the 20 business tables plus the drizzle migrations table', async () => {
      const found = await rows(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`
      )
      const names = found.map((r) => String(r.name)).sort()
      expect(names).toEqual(
        [
          '__drizzle_migrations',
          'accounts',
          'activities',
          'activity_participants',
          'activity_types',
          'api_access_tokens',
          'audit_logs',
          'pending_registrations',
          'permissions',
          'reception_entries',
          'role_permissions',
          'roles',
          'sessions',
          'settings_countries',
          'settings_generic',
          'settings_social_networks',
          'user_media',
          'user_presence',
          'user_social',
          'users',
          'verification_tokens',
        ].sort()
      )
    })

    it('has exactly 31 triggers, all DEFINED as app_migrations', async () => {
      const found = await rows(
        `SELECT TRIGGER_NAME AS name, DEFINER AS definer FROM information_schema.TRIGGERS
          WHERE TRIGGER_SCHEMA = DATABASE()`
      )
      // 26 baseline + api_access_tokens ai/ad (no au: metadata immutable, the
      // last_used_at heartbeat is deliberately unaudited — user_presence stance)
      // + settings_social_networks ai/au/ad (append-only catalog, migration 0004).
      expect(found).toHaveLength(31)
      const definers = new Set(found.map((r) => String(r.definer).split('@')[0]))
      expect(definers).toEqual(new Set(['app_migrations']))
      expect(found.map((r) => String(r.name))).toEqual(
        expect.arrayContaining(['trg_audit_logs_no_update', 'trg_audit_logs_no_delete'])
      )
    })

    it('pending_email is a STORED generated column with the pending-only email expression', async () => {
      const found = await rows(
        `SELECT EXTRA AS extra, GENERATION_EXPRESSION AS expr FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pending_registrations'
            AND COLUMN_NAME = 'pending_email'`
      )
      expect(found).toHaveLength(1)
      expect(String(found[0].extra)).toContain('STORED GENERATED')
      expect(String(found[0].expr)).toContain("case when `status` = 'pending'")
    })

    it('every business table uses utf8mb4_unicode_ci', async () => {
      const found = await rows(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME <> '__drizzle_migrations'
            AND TABLE_COLLATION <> 'utf8mb4_unicode_ci'`
      )
      expect(found).toHaveLength(0)
    })
  })

  describe('audit write-path (§3.8 binding contract)', () => {
    it('SET @audit_* + mutations in one transaction produce attributed audit rows with approve/reject mapping', async () => {
      await conn.beginTransaction()
      try {
        await conn.query(`INSERT INTO roles (id, name) VALUES (?, 'Step4 Test Role')`, [ids.role])
        await conn.query(
          `INSERT INTO users (id, full_name, email, role_id)
            VALUES (?, 'Performer User', 'performer@step4.test', ?)`,
          [ids.performer, ids.role]
        )
        await conn.query(
          `SET @audit_user_id = ?, @audit_ip = '203.0.113.7', @audit_user_agent = 'vitest-step4'`,
          [ids.performer]
        )
        await conn.query(
          `INSERT INTO users (id, full_name, email, role_id)
            VALUES (?, 'Subject User', 'subject@step4.test', ?)`,
          [ids.subject, ids.role]
        )
        await conn.query(`UPDATE users SET status = 'suspended' WHERE id = ?`, [ids.subject])
        await conn.query(
          `INSERT INTO pending_registrations (id, full_name, email, status)
            VALUES (?, 'Reg One', 'reg1@step4.test', 'pending')`,
          [ids.approved]
        )
        await conn.query(`UPDATE pending_registrations SET status = 'approved' WHERE id = ?`, [
          ids.approved,
        ])
        await conn.query(
          `INSERT INTO pending_registrations (id, full_name, email, status)
            VALUES (?, 'Reg Two', 'reg2@step4.test', 'pending')`,
          [ids.rejected]
        )
        await conn.query(`UPDATE pending_registrations SET status = 'rejected' WHERE id = ?`, [
          ids.rejected,
        ])

        const audit = await rows(
          `SELECT action, entity_type, entity_id, user_id, ip_address, user_agent
             FROM audit_logs
            WHERE entity_id IN ('${ids.subject}', '${ids.approved}', '${ids.rejected}')
            ORDER BY entity_type, action`
        )
        expect(audit).toHaveLength(6)

        const usersRows = audit.filter((r) => r.entity_type === 'users')
        expect(usersRows.map((r) => r.action)).toEqual(['create', 'update'])
        for (const r of usersRows) {
          expect(r.user_id).toBe(ids.performer)
          expect(r.ip_address).toBe('203.0.113.7')
          expect(r.user_agent).toBe('vitest-step4')
        }

        // Status-transition mapping: approve/reject instead of generic update.
        const approve = audit.find((r) => r.action === 'approve')
        const reject = audit.find((r) => r.action === 'reject')
        expect(approve?.entity_id).toBe(ids.approved)
        expect(reject?.entity_id).toBe(ids.rejected)

        const snapshots = await rows(
          `SELECT action, JSON_VALUE(previous_data, '$.status') AS prev_status,
                  JSON_VALUE(new_data, '$.status') AS new_status
             FROM audit_logs WHERE entity_type = 'pending_registrations' AND action IN ('approve','reject')`
        )
        expect(snapshots).toEqual(
          expect.arrayContaining([
            { action: 'approve', prev_status: 'pending', new_status: 'approved' },
            { action: 'reject', prev_status: 'pending', new_status: 'rejected' },
          ])
        )
      } finally {
        await conn.rollback()
      }
    })

    it('leaves no rows behind after rollback (audit rows are transactional too)', async () => {
      const found = await rows(
        `SELECT COUNT(*) AS cnt FROM audit_logs WHERE entity_id IN ('${ids.subject}','${ids.approved}','${ids.rejected}')`
      )
      expect(Number(found[0].cnt)).toBe(0)
    })
  })

  describe('immutability (privilege layer)', () => {
    it('app_user cannot UPDATE audit_logs (grants are INSERT/SELECT only)', async () => {
      await expect(
        conn.query(`UPDATE audit_logs SET action = 'login' WHERE entity_type = 'users'`)
      ).rejects.toMatchObject({ errno: 1142 })
    })

    it('app_user cannot DELETE from audit_logs', async () => {
      await expect(
        conn.query(`DELETE FROM audit_logs WHERE entity_type = 'users'`)
      ).rejects.toMatchObject({ errno: 1142 })
    })
  })

  describe('pending_email STORED unique semantics', () => {
    it('blocks duplicate pending emails but allows re-registration after a decision', async () => {
      await conn.beginTransaction()
      try {
        await conn.query(`SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = NULL`)
        await conn.query(
          `INSERT INTO pending_registrations (id, full_name, email, status)
            VALUES (?, 'Dup One', 'dup@step4.test', 'pending')`,
          [ids.dupA]
        )
        await expect(
          conn.query(
            `INSERT INTO pending_registrations (id, full_name, email, status)
              VALUES (?, 'Dup Two', 'dup@step4.test', 'pending')`,
            [ids.dupB]
          )
        ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' })

        // After a decision pending_email becomes NULL → unique index allows the re-registration.
        await conn.query(`UPDATE pending_registrations SET status = 'rejected' WHERE id = ?`, [
          ids.dupA,
        ])
        await conn.query(
          `INSERT INTO pending_registrations (id, full_name, email, status)
            VALUES (?, 'Dup Three', 'dup@step4.test', 'pending')`,
          [ids.dupB]
        )
        const found = await rows(
          `SELECT id, status, pending_email FROM pending_registrations WHERE email = 'dup@step4.test' ORDER BY id`
        )
        expect(found).toEqual([
          { id: ids.dupA, status: 'rejected', pending_email: null },
          { id: ids.dupB, status: 'pending', pending_email: 'dup@step4.test' },
        ])
      } finally {
        await conn.rollback()
      }
    })
  })
})
