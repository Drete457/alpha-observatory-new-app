import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { encode } from 'next-auth/jwt'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'

export const FIXTURE_IDS = {
  active: 'e2e00000-0000-4000-8000-000000000001',
  inactive: 'e2e00000-0000-4000-8000-000000000002',
  suspended: 'e2e00000-0000-4000-8000-000000000003',
  ghost: 'e2e00000-0000-4000-8000-000000000004',
  admin: 'e2e00000-0000-4000-8000-000000000005',
  editor: 'e2e00000-0000-4000-8000-000000000006',
} as const

const SEED_READ_ROLE = '10000000-0000-4000-8000-000000000003'
const SEED_ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const SEED_EDITOR_ROLE = '10000000-0000-4000-8000-000000000002'

export interface E2eCookies {
  active: string
  inactive: string
  suspended: string
  ghost: string
  admin: string
  editor: string
}

export function cookieFile(): string {
  return path.join(process.cwd(), 'tests', 'e2e', '.cookies.json')
}

async function globalSetup(): Promise<void> {
  const root = process.cwd()
  for (const file of ['.env.local', '.env']) {
    const p = path.join(root, file)
    if (existsSync(p)) dotenv.config({ path: p })
  }
  const databaseUrl = process.env.DATABASE_URL
  const secret = process.env.AUTH_SECRET
  if (!databaseUrl || !secret) {
    throw new Error(
      'e2e global setup: DATABASE_URL and AUTH_SECRET must be set (tests/e2e/fixtures)'
    )
  }

  const conn = await mysql.createConnection({
    uri: databaseUrl,
    multipleStatements: false,
  })
  try {
    const setCtx = async () => {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-fixture'"
      )
    }
    // reset fixtures (audit AFTER DELETE rows are the correct append-only record)
    for (const id of Object.values(FIXTURE_IDS)) {
      await setCtx()
      await conn.execute('DELETE FROM accounts WHERE user_id = ?', [id])
      await conn.execute('DELETE FROM users WHERE id = ?', [id])
    }
    const rows: Array<[string, string, 'active' | 'inactive' | 'suspended', string]> = [
      [FIXTURE_IDS.active, 'e2e-active@alpha.test', 'active', SEED_READ_ROLE],
      [FIXTURE_IDS.inactive, 'e2e-inactive@alpha.test', 'inactive', SEED_READ_ROLE],
      [FIXTURE_IDS.suspended, 'e2e-suspended@alpha.test', 'suspended', SEED_READ_ROLE],
      [FIXTURE_IDS.admin, 'e2e-admin@alpha.test', 'active', SEED_ADMIN_ROLE],
      [FIXTURE_IDS.editor, 'e2e-editor@alpha.test', 'active', SEED_EDITOR_ROLE],
    ]
    for (const [id, email, status, roleId] of rows) {
      await setCtx()
      const label =
        id === FIXTURE_IDS.admin ? 'admin' : id === FIXTURE_IDS.editor ? 'editor' : status
      await conn.execute(
        'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
        [id, `E2E ${label}`, email, roleId, status]
      )
    }
    await setCtx()
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [FIXTURE_IDS.ghost, 'E2E Ghost', 'e2e-ghost@alpha.test', SEED_READ_ROLE, 'active']
    )
    await setCtx()
    await conn.execute('DELETE FROM users WHERE id = ?', [FIXTURE_IDS.ghost])
    await setCtx()
  } finally {
    await conn.end()
  }

  const cookies = {} as E2eCookies
  for (const [key, id] of Object.entries(FIXTURE_IDS) as Array<[keyof E2eCookies, string]>) {
    // session_version: 1 matches the fixtures' DB default (tokens without it are
    // treated as fresh logins).
    cookies[key] = await encode({
      salt: 'authjs.session-token',
      secret,
      token: { id, name: `E2E ${key}`, email: `e2e-${key}@alpha.test`, session_version: 1 },
    })
  }
  writeFileSync(cookieFile(), JSON.stringify(cookies), 'utf-8')
}

export default globalSetup
