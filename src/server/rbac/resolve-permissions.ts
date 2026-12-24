import { auth } from '@/server/auth/config'
import { getSessionUserStatus } from '@/server/auth/queries'
import { roleRepository } from '@/server/repositories/role.repository'
import { PermissionDeniedError } from '@/lib/errors'

/** Authenticated + fresh-status + permission-keyed context for server-side consumers. */
export interface ResolvedSession {
  userId: string
  roleId: string
  status: 'active' | 'inactive' | 'suspended'
  permissions: string[]
}

export async function resolvePermissions(
  options: {
    requireActive?: boolean
  } = {}
): Promise<ResolvedSession | null> {
  const { requireActive = true } = options
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return null

  const fresh = await getSessionUserStatus(userId)
  if (!fresh) {
    // Row deleted/soft-deleted after the JWT was issued → treat as unauthenticated.
    return null
  }
  if (requireActive && fresh.status !== 'active') return null

  const permissions = await roleRepository.getPermissionsByRoleId(fresh.role_id)
  return { userId, roleId: fresh.role_id, status: fresh.status, permissions }
}

export async function requirePermission(permission: string): Promise<void> {
  const resolved = await resolvePermissions({ requireActive: true })
  if (!resolved) {
    throw new PermissionDeniedError('Not authenticated or account is not active')
  }
  if (!resolved.permissions.includes(permission)) {
    throw new PermissionDeniedError(
      'You do not have permission to perform this action: ' + permission
    )
  }
}

/** Boolean form for server components / PermissionGate (never a security boundary alone). */
export async function hasPermission(permission: string): Promise<boolean> {
  try {
    await requirePermission(permission)
    return true
  } catch {
    return false
  }
}
