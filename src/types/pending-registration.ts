import type { SocialEntry } from './social'

export type PendingRegistrationStatus = 'pending' | 'approved' | 'rejected'

export interface PendingRegistration {
  id: string
  full_name: string
  email: string
  followed_by_id: string | null
  country_id: string | null
  local_hour: string | null
  media_contacted: string[] | null
  /** [{platform, handle}] captured at submission; copied to user_social on approval. */
  social: SocialEntry[] | null
  first_activity_date: Date | null
  contacted_by_id: string | null
  gender: 'male' | 'female' | 'other' | 'prefer_not_to_say' | null
  group_age: '18-25' | '26-35' | '36-50' | '50+' | null
  occupation: string | null
  contact_type: 'volunteer' | 'beneficiary' | 'partner' | 'other' | null
  role_id: string | null
  status: PendingRegistrationStatus
  submitted_at: Date
  ip_address: string | null
  user_agent: string | null
  reviewed_by_id: string | null
  reviewed_at: Date | null
  review_notes: string | null
  promoted_to_user_id: string | null
}

export interface PendingFilters {
  search?: string
}

export interface PendingRegistrationDTO extends Omit<
  PendingRegistration,
  | 'submitted_at'
  | 'reviewed_at'
  | 'followed_by_id'
  | 'country_id'
  | 'contacted_by_id'
  | 'role_id'
  | 'reviewed_by_id'
  | 'promoted_to_user_id'
> {
  submitted_at: string
  reviewed_at: string | null
  followed_by: { id: string; full_name: string } | null
  country: { id: string; name: string } | null
  contacted_by: { id: string; full_name: string } | null
  role: { id: string; name: string } | null
  reviewed_by: { id: string; full_name: string } | null
  promoted_to_user: { id: string; full_name: string } | null
  email_exists_in_users?: boolean
}
