export interface Role {
  id: string
  name: string
  description: string | null
  is_system: boolean
  created_at: Date
}

export interface Permission {
  id: string
  key: string
  description: string | null
}

export interface RoleWithPermissions extends Role {
  permissions: Permission[]
}
