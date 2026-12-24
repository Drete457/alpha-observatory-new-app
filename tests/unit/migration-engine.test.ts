/**
 * The dry-run path exercises the FULL engine logic (pool stubbed to "empty database"),
 * so counts, orphans, warnings and error rows are proven deterministically here; the
 * integration test then proves the same fixture against the live MariaDB.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadFirebaseExport } from '@/server/migration/loader'
import { runLegacyMigration } from '@/server/migration/engine'
import { emptyReport, type MigrationIdMaps } from '@/server/migration/types'

const FIXTURE_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'firebase-export')

async function dryRunFixture() {
  const source = loadFirebaseExport(FIXTURE_DIR)
  const maps: MigrationIdMaps = {} // fresh
  const report = await runLegacyMigration({
    source,
    pool: null,
    dryRun: true,
    maps,
    sourceDir: FIXTURE_DIR,
    log: () => {},
  })
  return { source, maps, report }
}

describe('loadFirebaseExport', () => {
  it('loads the committed fixture with zero source errors', () => {
    const source = loadFirebaseExport(FIXTURE_DIR)
    expect(source.sourceErrors).toEqual([])
    expect(source.users).toHaveLength(5)
    expect(source.activities).toHaveLength(3)
    expect(source.activityParticipants).toHaveLength(4)
    expect(source.receptionEntries).toHaveLength(4)
    expect(source.pendingRegistrations).toHaveLength(4)
    expect(source.settingsCountries).toHaveLength(5)
    expect(source.settingsGeneric).toHaveLength(5)
    expect(source.roles).toHaveLength(2)
  })

  it('missing optional files are markers, not errors', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zzp11-load-'))
    writeFileSync(
      path.join(dir, 'users.json'),
      JSON.stringify([{ id: 'u1', name: 'Solo', email: 'solo@x.test' }])
    )
    const source = loadFirebaseExport(dir)
    expect(source.sourceErrors).toEqual([])
    expect(source.missingFiles).toContain('activities.json')
    expect(source.activities).toEqual([])
  })

  it('structural corruption → sourceErrors (bad JSON, non-array, id-less records)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zzp11-load-'))
    writeFileSync(path.join(dir, 'users.json'), '{not json')
    writeFileSync(path.join(dir, 'activities.json'), JSON.stringify({ nope: true }))
    writeFileSync(
      path.join(dir, 'receptionEntries.json'),
      JSON.stringify([{ id: 'r1' }, { name: 'no id' }, 'scalar', { id: 'r1' }])
    )
    const source = loadFirebaseExport(dir, { requireUsers: false })
    expect(source.sourceErrors.some((e) => e.startsWith('users:'))).toBe(true)
    expect(source.sourceErrors.some((e) => e.startsWith('activities:'))).toBe(true)
    expect(source.sourceErrors.some((e) => e.includes('no string "id"'))).toBe(true)
    expect(source.sourceErrors.some((e) => e.includes('duplicate firebase id'))).toBe(true)
    expect(source.receptionEntries).toHaveLength(1)
  })
})

describe('runLegacyMigration dry-run over the fixture (empty DB)', () => {
  it('completes with ZERO errors and reports the expected per-table totals', async () => {
    const { report } = await dryRunFixture()
    expect(report.errors).toEqual([])
    expect(report.mode).toBe('dry-run')
    expect(report.summary.users?.total).toBe(5)
    expect(report.summary.users?.migrated).toBe(5)
    expect(report.summary.activities?.migrated).toBe(3)
    expect(report.summary.reception_entries?.migrated).toBe(4)
    expect(report.summary.pending_registrations?.migrated).toBe(4)
    expect(report.summary.settings_generic?.migrated).toBe(5)
    expect(report.duration_ms).toBeGreaterThanOrEqual(0)
    expect(new Date(report.finished_at).getTime()).toBeGreaterThan(0)
  })

  it('normalization warnings: unknown gender, unknown role, bad country code, invalid tz, bad ip', async () => {
    const { report } = await dryRunFixture()
    const warning = (table: string, field: string) =>
      report.warnings.find((w) => w.table === table && w.field === field)
    expect(warning('users', 'gender')?.value).toBe('unknown-gender')
    expect(warning('users', 'role')?.action).toBe('defaulted_to_read')
    const tzWarnings = report.warnings.filter(
      (w) => w.table === 'settings_countries' && w.field === 'timezone'
    )
    expect(tzWarnings.map((w) => w.value)).toEqual(
      expect.arrayContaining(['Mars/Olympus', 'Invalid/Zone'])
    )
    expect(warning('pending_registrations', 'ipAddress')?.value).toBe('999.1.1.1')
    expect(warning('activity_types', 'name')?.action).toBe('created_from_export')
    // status fallback: weird-status user → inactive + warning
    expect(warning('users', 'status')?.action).toBe('set_to_inactive')
    expect(report.errors).toEqual([])
  })

  it('invalid ISO-2 country code is a report ERROR', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zzp11-country-'))
    writeFileSync(path.join(dir, 'users.json'), JSON.stringify([]))
    writeFileSync(
      path.join(dir, 'settingsCountries.json'),
      JSON.stringify([{ id: 'c1', name: 'Narnia', code: 'NARNIA' }])
    )
    const source = loadFirebaseExport(dir, { requireUsers: false })
    const report = await runLegacyMigration({
      source,
      pool: null,
      dryRun: true,
      maps: {},
      sourceDir: dir,
      log: () => {},
    })
    expect(
      report.errors.some((e) => e.table === 'settings_countries' && e.record_id === 'c1')
    ).toBe(true)
  })

  it('orphans: missing user references are NULL-flagged with the mapping action', async () => {
    const { report } = await dryRunFixture()
    const followed = report.orphans.find((o) => o.table === 'users' && o.field === 'followed_by_id')
    expect(followed).toMatchObject({
      field: 'followed_by_id',
      missing_firebase_id: 'fb_missing_user',
      action: 'set_to_null',
    })
    expect(report.orphans.some((o) => o.field === 'created_by_id')).toBe(true)
    expect(report.orphans.some((o) => o.field === 'activity_id')).toBe(true)
    expect(report.summary.users?.orphans).toBe(1) // fb_u_003.followedBy only
    expect(report.summary.activities?.orphans).toBe(1) // fb_a_002.createdBy
    expect(report.summary.reception_entries?.orphans).toBe(2) // fb_r_004 user + createdBy
    expect(report.summary.pending_registrations?.orphans).toBe(1) // fb_pr_003.reviewedBy
    expect(report.summary.settings_generic?.orphans).toBe(1) // feature_ical.updatedBy
  })

  it('id map is populated with uuid-shaped values (state file contract)', async () => {
    const { maps } = await dryRunFixture()
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    expect(Object.keys(maps.users ?? {})).toHaveLength(5)
    for (const id of Object.values(maps.users ?? {})) expect(id).toMatch(uuid)
    expect(Object.keys(maps.activity_types ?? {}).length).toBeGreaterThanOrEqual(1)
  })

  it('dry-run is idempotent against its own state (all rows skip)', async () => {
    const { maps, report } = await dryRunFixture()
    const second = await runLegacyMigration({
      source: loadFirebaseExport(FIXTURE_DIR),
      pool: null,
      dryRun: true,
      maps,
      sourceDir: FIXTURE_DIR,
      log: () => {},
    })
    for (const table of ['users', 'activities', 'reception_entries', 'settings_countries']) {
      expect(second.summary[table]?.migrated).toBe(0)
      expect(second.summary[table]?.skipped).toBeGreaterThan(0)
    }
    expect(second.errors).toEqual(report.errors)
  })

  it('source structural errors flow into report.errors under their table label', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zzp11-srcerr-'))
    writeFileSync(path.join(dir, 'users.json'), 'garbage{')
    const source = loadFirebaseExport(dir, { requireUsers: false })
    const report = await runLegacyMigration({
      source,
      pool: null,
      dryRun: true,
      maps: {},
      sourceDir: dir,
      log: () => {},
    })
    expect(report.errors[0]).toMatchObject({ table: 'users' })
  })
})

describe('runLegacyMigration reports shape', () => {
  it('emptyReport produces the mapping §Relatório skeleton', () => {
    const report = emptyReport('execute', 'data/firebase-export')
    expect(Object.keys(report).sort()).toEqual(
      [
        'duration_ms',
        'errors',
        'finished_at',
        'mode',
        'orphans',
        'source_dir',
        'started_at',
        'summary',
        'validation',
        'warnings',
      ].sort()
    )
  })
})
