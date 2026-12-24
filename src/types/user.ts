import type { SocialEntry, UserSocialEntry } from './social'

// Database entity (raw from DB — mirrors the `users` table exactly)
export interface User {
  id: string
  full_name: string
  email: string
  email_verified: Date | null
  image: string | null
  followed_by_id: string | null
  country_id: string | null
  local_hour: string | null
  media_contacted: string[] | null // JSON column, normalized via user_media table
  first_activity_date: Date | null
  contacted_by_id: string | null
  gender: 'male' | 'female' | 'other' | 'prefer_not_to_say' | null
  group_age: '18-25' | '26-35' | '36-50' | '50+' | null
  occupation: string | null
  contact_type: 'volunteer' | 'beneficiary' | 'partner' | 'other' | null
  role_id: string
  status: 'active' | 'inactive' | 'suspended'
  created_at: Date
  updated_at: Date
  created_by_id: string | null
  deleted_at: Date | null
  deleted_by_id: string | null
}

// DTO for UI (relations resolved, dates as ISO strings)
export interface UserDTO {
  id: string
  full_name: string
  email: string
  image: string | null
  followed_by: { id: string; full_name: string } | null
  country: { id: string; name: string; code: string } | null
  local_hour: string | null
  media_contacted: Array<{ id: string; media_type: string }>
  social: UserSocialEntry[]
  first_activity_date: string | null
  contacted_by: { id: string; full_name: string } | null
  gender: string | null
  group_age: string | null
  occupation: string | null
  contact_type: string | null
  role: { id: string; name: string }
  status: 'active' | 'inactive' | 'suspended'
  created_at: string
  updated_at: string
}

// Input types for forms
export interface CreateUserInput {
  full_name: string
  email: string
  followed_by_id?: string
  country_id?: string
  local_hour?: string
  media_contacted?: string[]
  /** Normalized entries (non-blank handles only); written to user_social in-tx. */
  social?: SocialEntry[]
  first_activity_date?: string
  contacted_by_id?: string
  gender?: 'male' | 'female' | 'other' | 'prefer_not_to_say'
  group_age?: '18-25' | '26-35' | '36-50' | '50+'
  occupation?: string
  contact_type?: 'volunteer' | 'beneficiary' | 'partner' | 'other'
  role_id: string
  status?: 'active' | 'inactive' | 'suspended'
}

export interface UpdateUserInput extends Partial<CreateUserInput> {
  id: string
}

// Filter types
export interface UserFilters {
  status?: 'active' | 'inactive' | 'suspended'
  role_id?: string
  country_id?: string
  search?: string
  created_after?: string
  created_before?: string
  contact_type?: 'volunteer' | 'beneficiary' | 'partner' | 'other'
  gender?: 'male' | 'female' | 'other' | 'prefer_not_to_say'
  group_age?: '18-25' | '26-35' | '36-50' | '50+'
}
