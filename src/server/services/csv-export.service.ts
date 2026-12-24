import { userRepository } from '@/server/repositories/user.repository'
import type { UserFilters } from '@/types/user'

export interface UserExportWindow {
  from?: string
  to?: string
}

const EXPORT_HEADERS = [
  'Full name',
  'Email',
  'Followed by',
  'Country',
  'Local Hour',
  'Media Contacted',
  'First activity date',
  'Contacted by',
  'Gender',
  'Group Age',
  'Occupation',
  'Contact type',
  'Role',
  'Status',
  'Activity type',
  'Activity date',
  'Activity title',
  'Attended at',
  'Participation notes',
] as const

/** RFC 4180 escaping + formula-injection neutralization (see file header). */
export function escapeCsv(value: string | null | undefined): string {
  let text = value ?? ''
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\n\r]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"'
  }
  return text
}

function iso(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) return ''
  return value instanceof Date ? value.toISOString() : String(value)
}

/**
 * Build the full CSV for the filter set. Returns the stream AND the row count so the
 * caller can decide the empty/audit semantics before flushing headers (the export audit
 * row is written by the ROUTE, not here — no table mutation exists to trigger-hook, so
 * it is a permitted manual write like login/logout; see audit.service header).
 */
export async function buildUsersCsv(
  filters: UserFilters,
  window: UserExportWindow = {}
): Promise<{ stream: ReadableStream<Uint8Array>; rows: number }> {
  const [users, participations] = await Promise.all([
    userRepository.listForExport(filters),
    userRepository.listParticipations(filters, window),
  ])

  const byUser = new Map<string, typeof participations>()
  for (const p of participations) {
    const list = byUser.get(p.user_id)
    if (list) list.push(p)
    else byUser.set(p.user_id, [p])
  }

  const encoder = new TextEncoder()
  const lines: string[] = [EXPORT_HEADERS.join(',') + '\r\n']

  for (const u of users) {
    const base = [
      u.full_name,
      u.email,
      u.followed_by_name,
      u.country_name,
      u.local_hour,
      Array.isArray(u.media_contacted) ? (u.media_contacted as string[]).join(';') : '',
      iso(u.first_activity_date),
      u.contacted_by_name,
      u.gender,
      u.group_age,
      u.occupation,
      u.contact_type,
      u.role_name,
      u.status,
    ]
    const parts = byUser.get(u.id)
    if (!parts || parts.length === 0) {
      lines.push([...base, '', '', '', '', ''].map(escapeCsv).join(',') + '\r\n')
      continue
    }
    for (const p of parts) {
      lines.push(
        [
          ...base,
          p.activity_type_name,
          iso(p.activity_date),
          p.activity_title,
          iso(p.attended_at),
          p.participation_notes ?? '',
        ]
          .map(escapeCsv)
          .join(',') + '\r\n'
      )
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
  return { stream, rows: users.length }
}
