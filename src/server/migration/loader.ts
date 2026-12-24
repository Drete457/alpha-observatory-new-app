import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type {
  FirebaseActivity,
  FirebaseActivityParticipant,
  FirebaseCountry,
  FirebaseExport,
  FirebaseGenericSetting,
  FirebasePendingRegistration,
  FirebaseReceptionEntry,
  FirebaseRecord,
  FirebaseRole,
  FirebaseUser,
} from './types'

interface FileSpec {
  /** Export file name. */
  file: string
  /** Key on FirebaseExport / report table label. */
  table: string
  optional: boolean
}

const FILES: FileSpec[] = [
  { file: 'users.json', table: 'users', optional: false },
  { file: 'activities.json', table: 'activities', optional: true },
  { file: 'activityParticipants.json', table: 'activity_participants', optional: true },
  { file: 'receptionEntries.json', table: 'reception_entries', optional: true },
  { file: 'pendingRegistrations.json', table: 'pending_registrations', optional: true },
  { file: 'settingsCountries.json', table: 'settings_countries', optional: true },
  { file: 'settingsGeneric.json', table: 'settings_generic', optional: true },
  { file: 'roles.json', table: 'roles', optional: true },
]

function parseFile(
  dir: string,
  spec: FileSpec,
  missingFiles: string[],
  sourceErrors: string[]
): FirebaseRecord[] {
  const fullPath = path.join(dir, spec.file)
  if (!existsSync(fullPath)) {
    missingFiles.push(spec.file)
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(fullPath, 'utf8'))
  } catch (error) {
    sourceErrors.push(
      `${spec.table}: ${spec.file} is not valid JSON (${error instanceof Error ? error.message : String(error)})`
    )
    return []
  }
  if (!Array.isArray(parsed)) {
    sourceErrors.push(`${spec.table}: ${spec.file} must contain a JSON array`)
    return []
  }
  const out: FirebaseRecord[] = []
  const seen = new Set<string>()
  parsed.forEach((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      sourceErrors.push(`${spec.table}: ${spec.file}[${index}] is not an object`)
      return
    }
    const record = item as FirebaseRecord
    const id = record.id
    if (typeof id !== 'string' || id.trim() === '') {
      sourceErrors.push(`${spec.table}: ${spec.file}[${index}] has no string "id"`)
      return
    }
    if (seen.has(id)) {
      sourceErrors.push(`${spec.table}: ${spec.file} duplicate firebase id "${id}"`)
      return
    }
    seen.add(id)
    out.push(record)
  })
  return out
}

export interface LoadOptions {
  /** Require users.json to exist and be non-empty (production runs) — default true. */
  requireUsers?: boolean
}

export function loadFirebaseExport(dir: string, options: LoadOptions = {}): FirebaseExport {
  const missingFiles: string[] = []
  const sourceErrors: string[] = []
  const byTable = new Map<string, FirebaseRecord[]>()
  for (const spec of FILES) {
    byTable.set(spec.table, parseFile(dir, spec, missingFiles, sourceErrors))
  }

  if (options.requireUsers !== false && byTable.get('users')!.length === 0) {
    sourceErrors.push('users: export contains no migratable users (empty or unreadable)')
  }

  // activityParticipants.json uses doc ids too, but its natural identity is the pair —
  // synthesize a stable map-key id when the export omits one.
  const participants: FirebaseActivityParticipant[] = byTable
    .get('activity_participants')!
    .map((r, i) => ({
      activityId: r.activityId ?? r.activity_id,
      userId: r.userId ?? r.user_id,
      attendedAt: r.attendedAt,
      notes: r.notes,
      addedBy: r.addedBy,
      id:
        typeof r.id === 'string' && r.id !== ''
          ? r.id
          : `synthetic-${i}-${String(r.activityId ?? '')}-${String(r.userId ?? '')}`,
    }))

  return {
    users: byTable.get('users') as unknown as FirebaseUser[],
    activities: byTable.get('activities') as unknown as FirebaseActivity[],
    activityParticipants: participants,
    receptionEntries: byTable.get('reception_entries') as unknown as FirebaseReceptionEntry[],
    pendingRegistrations: byTable.get(
      'pending_registrations'
    ) as unknown as FirebasePendingRegistration[],
    settingsCountries: byTable.get('settings_countries') as unknown as FirebaseCountry[],
    settingsGeneric: byTable.get('settings_generic') as unknown as FirebaseGenericSetting[],
    roles: byTable.get('roles') as unknown as FirebaseRole[],
    missingFiles,
    sourceErrors,
  }
}
