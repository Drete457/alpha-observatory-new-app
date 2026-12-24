import type { Role } from './rbac'

export type { SocialNetwork, SocialNetworkWithUsage } from './social'

export type GenericSettingType = 'string' | 'number' | 'boolean' | 'json'

/** Row shape of settings_generic (id is a VARCHAR(100) KEY, not a UUID). */
export interface GenericSetting {
  id: string
  value: unknown
  type: GenericSettingType
  description: string | null
  updated_at: Date
  updated_by_id: string | null
}

/** Client-facing generic setting: updated_by resolved, dates ISO. */
export interface GenericSettingDTO {
  id: string
  value: unknown
  type: GenericSettingType
  description: string | null
  updated_at: string
  updated_by: { id: string; full_name: string } | null
}

export interface Country {
  id: string
  name: string
  code: string
  timezone: string
  is_active: boolean
}

export interface CountryWithUsage extends Country {
  users_count: number
}

export interface SetRolePermissionsInput {
  role_id: string
  permission_ids: string[]
}

/** Roles (contract shape, real permission ids/keys/descriptions from the DB). */
export interface RolesMatrix {
  roles: Array<Role & { permissions: string[] }>
  /** Everything assignable, sorted by key — the checkbox columns. */
  permissions: Array<{ id: string; key: string; description: string | null }>
}
