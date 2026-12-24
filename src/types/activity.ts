// ---------------------------------------------------------------------------
// activity_types
// ---------------------------------------------------------------------------

export interface ActivityType {
  id: string
  name: string
  description: string | null
  is_active: boolean
  created_at: Date
  created_by_id: string | null
}

export interface ActivityTypeWithUsage extends ActivityType {
  activities_count: number
}

export interface CreateActivityTypeInput {
  name: string
  description?: string
  is_active?: boolean
}

export interface UpdateActivityTypeInput extends Partial<CreateActivityTypeInput> {
  id: string
}

// ---------------------------------------------------------------------------
// activities
// ---------------------------------------------------------------------------

export interface Activity {
  id: string
  activity_type_id: string
  activity_date: Date
  title: string
  notes: string | null
  created_at: Date
  updated_at: Date
  created_by_id: string | null
  deleted_at: Date | null
  deleted_by_id: string | null
}

// DTO for UI (relations resolved, dates as ISO strings)
export interface ActivityDTO {
  id: string
  activity_type: { id: string; name: string }
  activity_date: string
  title: string
  notes: string | null
  created_at: string
  updated_at: string
  participants_count: number
}

// Input types for forms
export interface CreateActivityInput {
  activity_type_id: string
  activity_date: string
  title: string
  notes?: string
}

export interface UpdateActivityInput extends Partial<CreateActivityInput> {
  id: string
}

export interface ActivityFilters {
  activity_type_id?: string
  date_from?: string
  date_to?: string
  search?: string
}

// ---------------------------------------------------------------------------
// activity_participants
// ---------------------------------------------------------------------------

export interface ActivityParticipant {
  id: string
  activity_id: string
  user_id: string
  attended_at: Date | null
  notes: string | null
  added_by_id: string | null
  created_at: Date
}

// DTO for UI (user relation resolved, dates as ISO strings)
export interface ActivityParticipantDTO {
  id: string
  user: { id: string; full_name: string; email: string }
  attended_at: string | null
  notes: string | null
}
