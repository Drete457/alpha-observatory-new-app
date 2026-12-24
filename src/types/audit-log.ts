export type AuditLogAction =
  'create' | 'update' | 'delete' | 'approve' | 'reject' | 'login' | 'logout' | 'export' | 'import'

export interface AuditLog {
  id: string
  action: AuditLogAction
  user_id: string | null
  entity_type: string
  entity_id: string
  previous_data: unknown
  new_data: unknown
  ip_address: string | null
  user_agent: string | null
  occurred_at: Date
}

export interface AuditLogDTO {
  id: string
  action: string
  user: { id: string; full_name: string } | null
  entity_type: string
  entity_id: string
  /** SENSITIVE VALUES ALREADY MASKED server-side (features/logs/lib/mask.ts). */
  previous_data: unknown
  new_data: unknown
  ip_address: string | null
  user_agent: string | null
  occurred_at: string
}

export interface AuditLogFilters {
  action?: string
  user_id?: string
  entity_type?: string
  date_from?: string
  date_to?: string
}
