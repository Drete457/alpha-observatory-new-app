import type { UserDTO } from '@/types/user'
import type { SocialFormEntry } from '@/types/social'

export type UserFormInitialValues = {
  full_name: string
  email: string
  role_id: string
  status: string
  country_id: string
  followed_by_id: string
  contacted_by_id: string
  local_hour: string
  media_contacted: string
  first_activity_date: string
  gender: string
  group_age: string
  occupation: string
  contact_type: string
  social: SocialFormEntry[]
}

/** UserDTO → form defaults ('' = unset strings; social keeps its entry array). */
export function dtoToFormValues(user: UserDTO): UserFormInitialValues {
  return {
    full_name: user.full_name,
    email: user.email,
    role_id: user.role.id,
    status: user.status,
    country_id: user.country?.id ?? '',
    followed_by_id: user.followed_by?.id ?? '',
    contacted_by_id: user.contacted_by?.id ?? '',
    local_hour: user.local_hour ?? '',
    media_contacted: user.media_contacted.map((m) => m.media_type).join(', '),
    first_activity_date: user.first_activity_date ? user.first_activity_date.slice(0, 10) : '',
    gender: user.gender ?? '',
    group_age: user.group_age ?? '',
    occupation: user.occupation ?? '',
    contact_type: user.contact_type ?? '',
    social: user.social.map((entry) => ({ platform: entry.platform, handle: entry.handle })),
  }
}

/** Format an ISO date/datetime for display in the active locale (empty for null). */
export function formatDate(iso: string | null | undefined, locale: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date)
}
