export interface SeedPermission {
  id: string
  key: string
  description: string
}

export interface SeedRole {
  id: string
  name: string
  description: string
  permissionKeys: string[]
}

export interface SeedActivityType {
  id: string
  name: string
  description: string
}

export interface SeedCountry {
  id: string
  name: string
  code: string
  timezone: string
}

export interface SeedSocialNetwork {
  id: string
  name: string
}

export const SEED_PERMISSIONS: SeedPermission[] = [
  {
    id: '20000000-0000-4000-8000-000000000001',
    key: 'users.read',
    description: 'View users and collaborator cards',
  },
  {
    id: '20000000-0000-4000-8000-000000000002',
    key: 'users.write',
    description: 'Create and edit users (includes activation)',
  },
  {
    id: '20000000-0000-4000-8000-000000000003',
    key: 'users.delete',
    description: 'Soft-delete users',
  },
  {
    id: '20000000-0000-4000-8000-000000000004',
    key: 'reception.read',
    description: 'View reception entries',
  },
  {
    id: '20000000-0000-4000-8000-000000000005',
    key: 'reception.write',
    description: 'Create and edit reception entries',
  },
  {
    id: '20000000-0000-4000-8000-000000000006',
    key: 'activities.read',
    description: 'View activities and participants',
  },
  {
    id: '20000000-0000-4000-8000-000000000007',
    key: 'activities.write',
    description: 'Create and edit activities',
  },
  {
    id: '20000000-0000-4000-8000-000000000008',
    key: 'activities.delete',
    description: 'Soft-delete activities',
  },
  {
    id: '20000000-0000-4000-8000-000000000009',
    key: 'approvals.review',
    description: 'View pending registrations',
  },
  {
    id: '20000000-0000-4000-8000-000000000010',
    key: 'approvals.approve',
    description: 'Approve pending registrations',
  },
  {
    id: '20000000-0000-4000-8000-000000000011',
    key: 'approvals.reject',
    description: 'Reject pending registrations',
  },
  {
    id: '20000000-0000-4000-8000-000000000012',
    key: 'settings.manage',
    description: 'Manage application settings (Admin only)',
  },
  {
    id: '20000000-0000-4000-8000-000000000013',
    key: 'logs.read',
    description: 'Read audit logs (Admin only)',
  },
  {
    id: '20000000-0000-4000-8000-000000000014',
    key: 'profile.self',
    description: 'View and edit own profile',
  },
  {
    id: '20000000-0000-4000-8000-000000000015',
    key: 'exports.csv',
    description: 'Download CSV exports',
  },
  {
    id: '20000000-0000-4000-8000-000000000016',
    key: 'dashboard.overview',
    description: 'Admin dashboard: database stats, health and online users (Admin only)',
  },
]

const ALL_PERMISSION_KEYS = SEED_PERMISSIONS.map((p) => p.key)

export const SEED_ROLES: SeedRole[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    name: 'Admin',
    description: 'Full access, including deletion, settings, logs, approvals and exports',
    permissionKeys: ALL_PERMISSION_KEYS,
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    name: 'Editor',
    description: 'Operational access to users, reception, activities, approvals and exports',
    permissionKeys: [
      'users.read',
      'users.write',
      'reception.read',
      'reception.write',
      'activities.read',
      'activities.write',
      'approvals.review',
      'approvals.approve',
      'approvals.reject',
      'exports.csv',
      'profile.self',
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    name: 'Read',
    description: 'Read-only access to permitted modules and own profile',
    permissionKeys: ['users.read', 'reception.read', 'activities.read', 'profile.self'],
  },
]

export const SEED_ACTIVITY_TYPES: SeedActivityType[] = [
  {
    id: '30000000-0000-4000-8000-000000000001',
    name: 'Contact session',
    description: 'One-to-one contact session with a collaborator',
  },
  {
    id: '30000000-0000-4000-8000-000000000002',
    name: 'Community Meeting (Alpha Cafe)',
    description: 'Community meeting in the Alpha Cafe format',
  },
  {
    id: '30000000-0000-4000-8000-000000000003',
    name: 'Actives Ambit (Base Ambit) Meeting',
    description: 'Actives ambit (base ambit) meeting',
  },
  {
    id: '30000000-0000-4000-8000-000000000004',
    name: 'Seasonal Event',
    description: 'Seasonal or one-off event',
  },
]

/**
 * Starter countries for testing/operations (idempotent seed — INSERT IGNORE, never
 * overwrites rows an admin has edited or deactivated). Manage more via
 * Administration → Settings → Countries.
 */
export const SEED_COUNTRIES: SeedCountry[] = [
  {
    id: '40000000-0000-4000-8000-000000000001',
    name: 'Portugal',
    code: 'PT',
    timezone: 'Europe/Lisbon',
  },
  {
    id: '40000000-0000-4000-8000-000000000002',
    name: 'Italy',
    code: 'IT',
    timezone: 'Europe/Rome',
  },
  {
    id: '40000000-0000-4000-8000-000000000003',
    name: 'Spain',
    code: 'ES',
    timezone: 'Europe/Madrid',
  },
  {
    id: '40000000-0000-4000-8000-000000000004',
    name: 'France',
    code: 'FR',
    timezone: 'Europe/Paris',
  },
  {
    id: '40000000-0000-4000-8000-000000000005',
    name: 'Germany',
    code: 'DE',
    timezone: 'Europe/Berlin',
  },
  {
    id: '40000000-0000-4000-8000-000000000006',
    name: 'United Kingdom',
    code: 'GB',
    timezone: 'Europe/London',
  },
  {
    id: '40000000-0000-4000-8000-000000000007',
    name: 'Brazil',
    code: 'BR',
    timezone: 'America/Sao_Paulo',
  },
  {
    id: '40000000-0000-4000-8000-000000000008',
    name: 'United States',
    code: 'US',
    timezone: 'America/New_York',
  },
  {
    id: '40000000-0000-4000-8000-000000000009',
    name: 'Switzerland',
    code: 'CH',
    timezone: 'Europe/Zurich',
  },
  {
    id: '40000000-0000-4000-8000-000000000010',
    name: 'Netherlands',
    code: 'NL',
    timezone: 'Europe/Amsterdam',
  },
]

/**
 * Starter social networks catalog (idempotent INSERT IGNORE — never overwrites an
 * admin's activation toggle). APPEND-ONLY by design: manage via Administration →
 * Settings → Social networks (add / deactivate, never delete or rename).
 */
export const SEED_SOCIAL_NETWORKS: SeedSocialNetwork[] = [
  { id: '50000000-0000-4000-8000-000000000001', name: 'TikTok' },
  { id: '50000000-0000-4000-8000-000000000002', name: 'Instagram' },
  { id: '50000000-0000-4000-8000-000000000003', name: 'Telegram' },
  { id: '50000000-0000-4000-8000-000000000004', name: 'WhatsApp' },
]

/** permission key -> id lookup used by the runner to expand role_permission links. */
export function permissionIdByKey(key: string): string {
  const found = SEED_PERMISSIONS.find((p) => p.key === key)
  if (!found) {
    throw new Error(`seed data integrity: role references unknown permission "${key}"`)
  }
  return found.id
}
