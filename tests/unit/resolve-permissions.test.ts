import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionDeniedError } from '@/lib/errors'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getSessionUserStatus: vi.fn(),
  getPermissionsByRoleId: vi.fn(),
}))

vi.mock('@/server/auth/config', () => ({ auth: mocks.auth }))
vi.mock('@/server/auth/queries', () => ({ getSessionUserStatus: mocks.getSessionUserStatus }))
vi.mock('@/server/repositories/role.repository', () => ({
  roleRepository: { getPermissionsByRoleId: mocks.getPermissionsByRoleId },
}))

import {
  hasPermission,
  requirePermission,
  resolvePermissions,
} from '@/server/rbac/resolve-permissions'

function session(userId: string) {
  return {
    user: {
      id: userId,
      email: 'x@y.z',
      full_name: 'X',
      role_id: 'stale',
      status: 'active',
      permissions: ['everything'],
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('resolvePermissions', () => {
  it('returns null without a session', async () => {
    mocks.auth.mockResolvedValue(null)
    expect(await resolvePermissions()).toBeNull()
    expect(mocks.getSessionUserStatus).not.toHaveBeenCalled()
  })

  it('returns null when the DB row is gone (JWT-only state is never trusted)', async () => {
    mocks.auth.mockResolvedValue(session('u1'))
    mocks.getSessionUserStatus.mockResolvedValue(null)
    expect(await resolvePermissions()).toBeNull()
  })

  it('rejects non-active users for requireActive (even with a JWT claiming active)', async () => {
    mocks.auth.mockResolvedValue(session('u1'))
    mocks.getSessionUserStatus.mockResolvedValue({ status: 'suspended', role_id: 'r1' })
    expect(await resolvePermissions({ requireActive: true })).toBeNull()
    // opt-out still resolves (tier-2 pages may show role info)
    mocks.getPermissionsByRoleId.mockResolvedValue(['profile.self'])
    expect(await resolvePermissions({ requireActive: false })).toEqual({
      userId: 'u1',
      roleId: 'r1',
      status: 'suspended',
      permissions: ['profile.self'],
    })
  })

  it('resolves permissions from the FRESH role_id, not the JWT claim', async () => {
    mocks.auth.mockResolvedValue(session('u1'))
    mocks.getSessionUserStatus.mockResolvedValue({ status: 'active', role_id: 'dbRole' })
    mocks.getPermissionsByRoleId.mockResolvedValue(['users.read'])
    const resolved = await resolvePermissions()
    expect(mocks.getPermissionsByRoleId).toHaveBeenCalledWith('dbRole')
    expect(resolved?.permissions).toEqual(['users.read'])
  })
})

describe('requirePermission', () => {
  it('throws PermissionDeniedError when unauthenticated', async () => {
    mocks.auth.mockResolvedValue(null)
    await expect(requirePermission('users.read')).rejects.toThrow(PermissionDeniedError)
  })

  it('throws when the fresh role lacks the key', async () => {
    mocks.auth.mockResolvedValue(session('u1'))
    mocks.getSessionUserStatus.mockResolvedValue({ status: 'active', role_id: 'r' })
    mocks.getPermissionsByRoleId.mockResolvedValue(['users.read'])
    await expect(requirePermission('users.delete')).rejects.toThrow(/users\.delete/)
  })

  it('passes for an active user holding the permission', async () => {
    mocks.auth.mockResolvedValue(session('u1'))
    mocks.getSessionUserStatus.mockResolvedValue({ status: 'active', role_id: 'r' })
    mocks.getPermissionsByRoleId.mockResolvedValue(['users.read'])
    await expect(requirePermission('users.read')).resolves.toBeUndefined()
  })
})

describe('hasPermission', () => {
  it('never throws; returns boolean', async () => {
    mocks.auth.mockResolvedValue(null)
    expect(await hasPermission('users.read')).toBe(false)
    mocks.auth.mockResolvedValue(session('u1'))
    mocks.getSessionUserStatus.mockResolvedValue({ status: 'active', role_id: 'r' })
    mocks.getPermissionsByRoleId.mockResolvedValue(['users.read'])
    expect(await hasPermission('users.read')).toBe(true)
  })
})
