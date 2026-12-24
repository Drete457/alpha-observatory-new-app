/**
 * NOTE: reads go through this.client() so they can participate in an in-flight
 * transaction (tx) when callers need snapshot-consistent permission resolution.
 */
import { and, eq, inArray } from 'drizzle-orm'
import { permissions, rolePermissions, roles } from '@/server/db/schema'
import { NotFoundError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type { Permission, Role, RoleWithPermissions } from '@/types/rbac'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

class RoleRepository extends BaseRepository {
  /** Fresh permission keys for a role (roles→role_permissions→permissions join). */
  async getPermissionsByRoleId(roleId: string, tx?: DatabaseTransaction): Promise<string[]> {
    const client = this.client(tx)
    const rows = await client
      .select({ key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permission_id))
      .where(eq(rolePermissions.role_id, roleId))
    return rows.map((r) => r.key)
  }

  async getRoleById(id: string, tx?: DatabaseTransaction): Promise<Role | null> {
    const client = this.client(tx)
    const rows = await client
      .select({
        id: roles.id,
        name: roles.name,
        description: roles.description,
        is_system: roles.is_system,
        created_at: roles.created_at,
      })
      .from(roles)
      .where(eq(roles.id, id))
      .limit(1)
    return rows[0] ?? null
  }

  async listRolesWithPermissions(tx?: DatabaseTransaction): Promise<RoleWithPermissions[]> {
    const client = this.client(tx)
    const roleRows = await client
      .select({
        id: roles.id,
        name: roles.name,
        description: roles.description,
        is_system: roles.is_system,
        created_at: roles.created_at,
      })
      .from(roles)
      .orderBy(roles.name)
    const linkRows = await client
      .select({ role_id: rolePermissions.role_id, key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permission_id))

    return roleRows.map((role) => ({
      ...role,
      permissions: linkRows
        .filter((l) => l.role_id === role.id)
        .map((l, i) => ({ id: String(i), key: l.key, description: null })),
    }))
  }

  async listPermissions(tx?: DatabaseTransaction): Promise<Permission[]> {
    const client = this.client(tx)
    return client
      .select({ id: permissions.id, key: permissions.key, description: permissions.description })
      .from(permissions)
      .orderBy(permissions.key)
  }

  /**
   * Role → REAL permission ids (the contract shape of listRolesWithPermissions synthesizes
   * fake ids from keys; the Admin editor needs the true link rows for the diff).
   */
  async listRolePermissionIds(
    tx?: DatabaseTransaction
  ): Promise<Array<{ role: Role; permission_ids: string[] }>> {
    const client = this.client(tx)
    const roleRows = await client
      .select({
        id: roles.id,
        name: roles.name,
        description: roles.description,
        is_system: roles.is_system,
        created_at: roles.created_at,
      })
      .from(roles)
      .orderBy(roles.name)
    const linkRows = await client
      .select({ role_id: rolePermissions.role_id, permission_id: rolePermissions.permission_id })
      .from(rolePermissions)
    return roleRows.map((role) => ({
      role,
      permission_ids: linkRows.filter((l) => l.role_id === role.id).map((l) => l.permission_id),
    }))
  }

  async setRolePermissions(
    roleId: string,
    permissionIds: string[],
    ctx: AuditContext
  ): Promise<string[]> {
    return this.withAudit(ctx, async (tx) => {
      const roleRows = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.id, roleId))
        .limit(1)
      if (roleRows.length === 0) {
        throw new NotFoundError(`Role ${roleId} not found`)
      }

      const wanted = [...new Set(permissionIds)]
      if (wanted.length > 0) {
        const found = await tx
          .select({ id: permissions.id })
          .from(permissions)
          .where(inArray(permissions.id, wanted))
        if (found.length !== wanted.length) {
          const known = new Set(found.map((p) => p.id))
          const unknown = wanted.filter((id) => !known.has(id))
          throw new NotFoundError(`Unknown permission ids: ${unknown.join(', ')}`)
        }
      }

      const currentRows = await tx
        .select({ permission_id: rolePermissions.permission_id })
        .from(rolePermissions)
        .where(eq(rolePermissions.role_id, roleId))
      const current = new Set(currentRows.map((r) => r.permission_id))
      const target = new Set(wanted)

      const toRemove = [...current].filter((id) => !target.has(id))
      const toAdd = wanted.filter((id) => !current.has(id))

      if (toRemove.length > 0) {
        await tx
          .delete(rolePermissions)
          .where(
            and(
              eq(rolePermissions.role_id, roleId),
              inArray(rolePermissions.permission_id, toRemove)
            )
          )
      }
      for (const permission_id of toAdd) {
        await tx.insert(rolePermissions).values({ role_id: roleId, permission_id })
      }

      return wanted
    })
  }
}

export const roleRepository = new RoleRepository()
