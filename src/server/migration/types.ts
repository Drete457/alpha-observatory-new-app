import type { Pool } from 'mysql2/promise'

// ---------------------------------------------------------------------------
// Input: manual Firebase export
// ---------------------------------------------------------------------------

export type FirebaseRecord = Record<string, unknown>

export interface FirebaseUser {
  id: string
  name?: unknown
  email?: unknown
  emailVerified?: unknown
  photoURL?: unknown
  followedBy?: unknown
  country?: unknown
  localHour?: unknown
  mediaContacted?: unknown
  firstActivityDate?: unknown
  contactedBy?: unknown
  gender?: unknown
  groupAge?: unknown
  occupation?: unknown
  contactType?: unknown
  role?: unknown
  status?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  createdBy?: unknown
  deletedAt?: unknown
  deletedBy?: unknown
  social?: unknown
  socialInfo?: unknown
}

export interface FirebaseActivity {
  id: string
  activityType?: unknown
  activityDate?: unknown
  title?: unknown
  notes?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  createdBy?: unknown
  deletedAt?: unknown
  deletedBy?: unknown
  /** Either embedded here or in the separate activityParticipants.json collection. */
  participants?: unknown
}

export interface FirebaseActivityParticipant {
  activityId?: unknown
  userId?: unknown
  attendedAt?: unknown
  notes?: unknown
  addedBy?: unknown
  /** Synthetic identity used for the id map (`${activityId}|${userId}`). */
  id: string
}

export interface FirebaseReceptionEntry {
  id: string
  entryDate?: unknown
  user?: unknown
  visitorName?: unknown
  purpose?: unknown
  notes?: unknown
  createdBy?: unknown
  createdAt?: unknown
}

export interface FirebasePendingRegistration {
  id: string
  fullName?: unknown
  email?: unknown
  followedBy?: unknown
  country?: unknown
  localHour?: unknown
  mediaContacted?: unknown
  firstActivityDate?: unknown
  contactedBy?: unknown
  gender?: unknown
  groupAge?: unknown
  occupation?: unknown
  contactType?: unknown
  role?: unknown
  status?: unknown
  submittedAt?: unknown
  ipAddress?: unknown
  userAgent?: unknown
  reviewedBy?: unknown
  reviewedAt?: unknown
  reviewNotes?: unknown
  promotedToUser?: unknown
}

export interface FirebaseCountry {
  id: string
  name?: unknown
  code?: unknown
  timezone?: unknown
  isActive?: unknown
}

export interface FirebaseGenericSetting {
  id: string
  key?: unknown
  value?: unknown
  type?: unknown
  description?: unknown
  updatedAt?: unknown
  updatedBy?: unknown
}

export interface FirebaseRole {
  id: string
  name?: unknown
  description?: unknown
  permissionKeys?: unknown
}

export interface FirebaseExport {
  users: FirebaseUser[]
  activities: FirebaseActivity[]
  activityParticipants: FirebaseActivityParticipant[]
  receptionEntries: FirebaseReceptionEntry[]
  pendingRegistrations: FirebasePendingRegistration[]
  settingsCountries: FirebaseCountry[]
  settingsGeneric: FirebaseGenericSetting[]
  roles: FirebaseRole[]
  /** Files that were missing on disk (tolerated — treated as empty collections). */
  missingFiles: string[]
  /** Structural problems found while loading (bad JSON, non-array, missing ids). */
  sourceErrors: string[]
}

// ---------------------------------------------------------------------------
// Id map / persisted migration state
// ---------------------------------------------------------------------------

/** table -> (firebase doc id -> generated CHAR(36) uuid). Child tables key on composites. */
export type MigrationIdMaps = Record<string, Record<string, string>>

export interface MigrationState {
  version: 1
  generated_at: string
  source_dir: string
  maps: MigrationIdMaps
}

// ---------------------------------------------------------------------------
// Output: migration_report.json
// ---------------------------------------------------------------------------

export interface TableSummary {
  total: number
  migrated: number
  /** Rows already present (id map or natural-key duplicate) — idempotent re-runs. */
  skipped: number
  orphans: number
  warnings: number
  errors: number
}

export interface OrphanEntry {
  table: string
  record_id: string
  field: string
  missing_firebase_id: string
  action: 'set_to_null'
}

export interface WarningEntry {
  table: string
  record_id: string
  field: string
  value: unknown
  action: string
}

export interface ErrorEntry {
  table: string
  record_id: string
  error: string
}

export interface ValidationCheck {
  name: string
  status: 'PASS' | 'FAIL' | 'SKIP'
  detail: string
}

export interface MigrationReport {
  started_at: string
  finished_at: string
  duration_ms: number
  mode: 'execute' | 'dry-run'
  source_dir: string
  summary: Record<string, TableSummary>
  orphans: OrphanEntry[]
  warnings: WarningEntry[]
  errors: ErrorEntry[]
  /** Populated by validateMigration() after the write pass (skipped in dry-run). */
  validation: ValidationCheck[]
}

// ---------------------------------------------------------------------------
// Engine plumbing
// ---------------------------------------------------------------------------

export interface MigrationDeps {
  pool: Pool
  source: FirebaseExport
  dryRun: boolean
  /**
   * Starting firebase-id -> uuid maps (from a previous run's state file). The engine
   * mutates the nested records as it inserts, so the caller can persist them afterwards
   * — this map IS the legacy-id linkage the frozen schema cannot store (D1).
   */
  maps: MigrationIdMaps
  log?: (message: string) => void
}

export function emptyTableSummary(): TableSummary {
  return { total: 0, migrated: 0, skipped: 0, orphans: 0, warnings: 0, errors: 0 }
}

export function emptyReport(mode: 'execute' | 'dry-run', sourceDir: string): MigrationReport {
  return {
    started_at: new Date().toISOString(),
    finished_at: '',
    duration_ms: 0,
    mode,
    source_dir: sourceDir,
    summary: {},
    orphans: [],
    warnings: [],
    errors: [],
    validation: [],
  }
}
