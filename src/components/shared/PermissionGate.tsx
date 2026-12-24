import { hasPermission } from '@/server/rbac/resolve-permissions'

export async function PermissionGate({
  permission,
  children,
  fallback = null,
}: {
  permission: string
  children: React.ReactNode
  fallback?: React.ReactNode
}) {
  const allowed = await hasPermission(permission)

  if (!allowed) {
    return <>{fallback}</>
  }

  return <>{children}</>
}
