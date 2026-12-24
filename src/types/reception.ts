export interface ReceptionEntry {
  id: string
  entry_date: Date
  user_id: string | null
  visitor_name: string | null
  purpose: string | null
  notes: string | null
  created_by_id: string | null
  created_at: Date
}

export interface ReceptionEntryDTO {
  id: string
  entry_date: string
  user: { id: string; full_name: string } | null
  visitor_name: string | null
  purpose: string | null
  notes: string | null
  created_by: { id: string; full_name: string }
  created_at: string
}

export interface CreateReceptionEntryInput {
  entry_date: string
  user_id?: string
  visitor_name?: string
  purpose?: string
  notes?: string
}

export interface ReceptionFilters {
  date_from?: string
  date_to?: string
  user_id?: string
  search?: string
}
