import { sql } from 'drizzle-orm'
import {
  boolean,
  char,
  datetime,
  foreignKey,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  unique,
  varchar,
} from 'drizzle-orm/mysql-core'

// ---------------------------------------------------------------------------
// RBAC
// ---------------------------------------------------------------------------

export const roles = mysqlTable(
  'roles',
  {
    id: char('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 100 }).notNull(),
    description: varchar('description', { length: 255 }),
    is_system: boolean('is_system').notNull().default(false),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [unique('uniq_roles_name').on(t.name)]
)

export const permissions = mysqlTable(
  'permissions',
  {
    id: char('id', { length: 36 }).primaryKey(),
    key: varchar('key', { length: 100 }).notNull(),
    description: varchar('description', { length: 255 }),
  },
  (t) => [unique('uniq_permissions_key').on(t.key)]
)

export const rolePermissions = mysqlTable(
  'role_permissions',
  {
    role_id: char('role_id', { length: 36 }).notNull(),
    permission_id: char('permission_id', { length: 36 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.role_id, t.permission_id] }),
    foreignKey({
      name: 'fk_role_permissions_role',
      columns: [t.role_id],
      foreignColumns: [roles.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_role_permissions_permission',
      columns: [t.permission_id],
      foreignColumns: [permissions.id],
    }).onDelete('cascade'),
  ]
)

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export const settingsCountries = mysqlTable(
  'settings_countries',
  {
    id: char('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 150 }).notNull(),
    code: char('code', { length: 2 }).notNull(),
    timezone: varchar('timezone', { length: 100 }).notNull(),
    is_active: boolean('is_active').notNull().default(true),
  },
  (t) => [
    unique('uniq_settings_countries_code').on(t.code),
    index('idx_settings_countries_active').on(t.is_active),
  ]
)

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export const users = mysqlTable(
  'users',
  {
    id: char('id', { length: 36 }).primaryKey(),
    full_name: varchar('full_name', { length: 255 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    email_verified: datetime('email_verified', { fsp: 3, mode: 'date' }),
    image: varchar('image', { length: 2048 }),

    followed_by_id: char('followed_by_id', { length: 36 }),
    country_id: char('country_id', { length: 36 }),
    local_hour: varchar('local_hour', { length: 100 }),
    media_contacted: json('media_contacted'),
    first_activity_date: datetime('first_activity_date', { fsp: 3, mode: 'date' }),
    contacted_by_id: char('contacted_by_id', { length: 36 }),

    gender: mysqlEnum('gender', ['male', 'female', 'other', 'prefer_not_to_say']),
    group_age: mysqlEnum('group_age', ['18-25', '26-35', '36-50', '50+']),
    occupation: varchar('occupation', { length: 255 }),
    contact_type: mysqlEnum('contact_type', ['volunteer', 'beneficiary', 'partner', 'other']),

    role_id: char('role_id', { length: 36 }).notNull(),
    status: mysqlEnum('status', ['active', 'inactive', 'suspended']).notNull().default('active'),

    /**
     * Server-side session revocation: stamped into the JWT at
     * login and re-checked on EVERY jwt refresh against the fresh DB row. Increment
     * ("sign out everywhere") destroys all previously issued cookies for this user.
     */
    session_version: int('session_version').notNull().default(1),

    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updated_at: datetime('updated_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
    created_by_id: char('created_by_id', { length: 36 }),
    deleted_at: datetime('deleted_at', { fsp: 3, mode: 'date' }),
    deleted_by_id: char('deleted_by_id', { length: 36 }),
  },
  (t) => [
    unique('uniq_users_email').on(t.email),

    index('idx_users_status').on(t.status),
    index('idx_users_role').on(t.role_id),
    index('idx_users_country').on(t.country_id),
    index('idx_users_followed_by').on(t.followed_by_id),
    index('idx_users_contacted_by').on(t.contacted_by_id),
    index('idx_users_first_activity_date').on(t.first_activity_date),
    index('idx_users_full_name').on(t.full_name),
    index('idx_users_deleted_at').on(t.deleted_at),

    foreignKey({
      name: 'fk_users_followed_by',
      columns: [t.followed_by_id],
      foreignColumns: [t.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_users_contacted_by',
      columns: [t.contacted_by_id],
      foreignColumns: [t.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_users_country',
      columns: [t.country_id],
      foreignColumns: [settingsCountries.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_users_role',
      columns: [t.role_id],
      foreignColumns: [roles.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fk_users_created_by',
      columns: [t.created_by_id],
      foreignColumns: [t.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_users_deleted_by',
      columns: [t.deleted_by_id],
      foreignColumns: [t.id],
    }).onDelete('set null'),
  ]
)

/**
 * Social networks catalog (admin-managed, append-only by design): networks can be
 * ADDED and (de)activated, NEVER deleted or renamed — user_social rows store the
 * platform NAME as a durable snapshot, so historical handles keep their meaning
 * even after a network is deactivated ("instagram disappears, xpto appears").
 * Declared after users: FK references users.id at build time.
 */
export const settingsSocialNetworks = mysqlTable(
  'settings_social_networks',
  {
    id: char('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 100 }).notNull(),
    is_active: boolean('is_active').notNull().default(true),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    created_by_id: char('created_by_id', { length: 36 }),
  },
  (t) => [
    unique('uniq_settings_social_networks_name').on(t.name),
    index('idx_settings_social_networks_active').on(t.is_active),
    foreignKey({
      name: 'fk_settings_social_networks_created_by',
      columns: [t.created_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

// ---------------------------------------------------------------------------
// settings_generic (declared after users: FK references users.id at build time)
// ---------------------------------------------------------------------------

export const settingsGeneric = mysqlTable(
  'settings_generic',
  {
    id: varchar('id', { length: 100 }).primaryKey(),
    value: json('value').notNull(),
    type: mysqlEnum('type', ['string', 'number', 'boolean', 'json']).notNull(),
    description: varchar('description', { length: 255 }),
    updated_at: datetime('updated_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
    updated_by_id: char('updated_by_id', { length: 36 }),
  },
  (t) => [
    foreignKey({
      name: 'fk_settings_generic_updated_by',
      columns: [t.updated_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

export const userMedia = mysqlTable(
  'user_media',
  {
    id: char('id', { length: 36 }).primaryKey(),
    user_id: char('user_id', { length: 36 }).notNull(),
    media_type: varchar('media_type', { length: 100 }).notNull(),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    foreignKey({
      name: 'fk_user_media_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
  ]
)

export const userSocial = mysqlTable(
  'user_social',
  {
    id: char('id', { length: 36 }).primaryKey(),
    user_id: char('user_id', { length: 36 }).notNull(),
    platform: varchar('platform', { length: 100 }).notNull(),
    handle: varchar('handle', { length: 255 }),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    foreignKey({
      name: 'fk_user_social_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
  ]
)

// ---------------------------------------------------------------------------
// Pending registrations
// ---------------------------------------------------------------------------

export const pendingRegistrations = mysqlTable(
  'pending_registrations',
  {
    id: char('id', { length: 36 }).primaryKey(),

    full_name: varchar('full_name', { length: 255 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),

    followed_by_id: char('followed_by_id', { length: 36 }),
    country_id: char('country_id', { length: 36 }),
    local_hour: varchar('local_hour', { length: 100 }),
    media_contacted: json('media_contacted'),
    /** [{platform, handle}] captured at submission; copied to user_social on approval. */
    social: json('social'),
    first_activity_date: datetime('first_activity_date', { fsp: 3, mode: 'date' }),
    contacted_by_id: char('contacted_by_id', { length: 36 }),

    gender: mysqlEnum('gender', ['male', 'female', 'other', 'prefer_not_to_say']),
    group_age: mysqlEnum('group_age', ['18-25', '26-35', '36-50', '50+']),
    occupation: varchar('occupation', { length: 255 }),
    contact_type: mysqlEnum('contact_type', ['volunteer', 'beneficiary', 'partner', 'other']),

    role_id: char('role_id', { length: 36 }),

    status: mysqlEnum('status', ['pending', 'approved', 'rejected']).notNull().default('pending'),

    submitted_at: datetime('submitted_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    ip_address: varchar('ip_address', { length: 45 }),
    user_agent: text('user_agent'),

    reviewed_by_id: char('reviewed_by_id', { length: 36 }),
    reviewed_at: datetime('reviewed_at', { fsp: 3, mode: 'date' }),
    review_notes: text('review_notes'),
    promoted_to_user_id: char('promoted_to_user_id', { length: 36 }),

    pending_email: varchar('pending_email', { length: 320 }).generatedAlwaysAs(
      sql`CASE WHEN \`status\` = 'pending' THEN \`email\` ELSE NULL END`,
      { mode: 'stored' }
    ),
  },
  (t) => [
    unique('uniq_pending_registrations_pending_email').on(t.pending_email),

    index('idx_pending_status').on(t.status),
    index('idx_pending_submitted_at').on(t.submitted_at),
    index('idx_pending_email').on(t.email),
    index('idx_pending_reviewed_by').on(t.reviewed_by_id),
    index('idx_pending_promoted_to_user').on(t.promoted_to_user_id),

    foreignKey({
      name: 'fk_pending_followed_by',
      columns: [t.followed_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_pending_contacted_by',
      columns: [t.contacted_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_pending_country',
      columns: [t.country_id],
      foreignColumns: [settingsCountries.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_pending_role',
      columns: [t.role_id],
      foreignColumns: [roles.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_pending_reviewed_by',
      columns: [t.reviewed_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_pending_promoted_to_user',
      columns: [t.promoted_to_user_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

// ---------------------------------------------------------------------------
// Activities
// ---------------------------------------------------------------------------

export const activityTypes = mysqlTable(
  'activity_types',
  {
    id: char('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 150 }).notNull(),
    description: text('description'),
    is_active: boolean('is_active').notNull().default(true),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    created_by_id: char('created_by_id', { length: 36 }),
  },
  (t) => [
    unique('uniq_activity_types_name').on(t.name),
    index('idx_activity_types_active').on(t.is_active),
    foreignKey({
      name: 'fk_activity_types_created_by',
      columns: [t.created_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

export const activities = mysqlTable(
  'activities',
  {
    id: char('id', { length: 36 }).primaryKey(),
    activity_type_id: char('activity_type_id', { length: 36 }).notNull(),
    activity_date: datetime('activity_date', { fsp: 3, mode: 'date' }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    notes: text('notes'),

    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updated_at: datetime('updated_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
    created_by_id: char('created_by_id', { length: 36 }),
    deleted_at: datetime('deleted_at', { fsp: 3, mode: 'date' }),
    deleted_by_id: char('deleted_by_id', { length: 36 }),
  },
  (t) => [
    index('idx_activities_date').on(t.activity_date),
    index('idx_activities_type').on(t.activity_type_id),
    index('idx_activities_created_by').on(t.created_by_id),
    index('idx_activities_deleted_at').on(t.deleted_at),

    foreignKey({
      name: 'fk_activities_type',
      columns: [t.activity_type_id],
      foreignColumns: [activityTypes.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fk_activities_created_by',
      columns: [t.created_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_activities_deleted_by',
      columns: [t.deleted_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

export const activityParticipants = mysqlTable(
  'activity_participants',
  {
    id: char('id', { length: 36 }).primaryKey(),
    activity_id: char('activity_id', { length: 36 }).notNull(),
    user_id: char('user_id', { length: 36 }).notNull(),
    attended_at: datetime('attended_at', { fsp: 3, mode: 'date' }),
    notes: text('notes'),
    added_by_id: char('added_by_id', { length: 36 }),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    unique('uniq_activity_participant').on(t.activity_id, t.user_id),
    index('idx_activity_participants_user').on(t.user_id),
    index('idx_activity_participants_attended_at').on(t.attended_at),
    index('idx_activity_participants_added_by').on(t.added_by_id),

    foreignKey({
      name: 'fk_activity_participants_activity',
      columns: [t.activity_id],
      foreignColumns: [activities.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_activity_participants_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_activity_participants_added_by',
      columns: [t.added_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

// ---------------------------------------------------------------------------
// Reception
// ---------------------------------------------------------------------------

export const receptionEntries = mysqlTable(
  'reception_entries',
  {
    id: char('id', { length: 36 }).primaryKey(),
    entry_date: datetime('entry_date', { fsp: 3, mode: 'date' }).notNull(),
    user_id: char('user_id', { length: 36 }),
    visitor_name: varchar('visitor_name', { length: 255 }),
    purpose: varchar('purpose', { length: 255 }),
    notes: text('notes'),
    created_by_id: char('created_by_id', { length: 36 }),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index('idx_reception_entry_date').on(t.entry_date),
    index('idx_reception_user').on(t.user_id),
    index('idx_reception_created_by').on(t.created_by_id),

    foreignKey({
      name: 'fk_reception_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'fk_reception_created_by',
      columns: [t.created_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

export const auditLogs = mysqlTable(
  'audit_logs',
  {
    id: char('id', { length: 36 }).primaryKey(),
    action: mysqlEnum('action', [
      'create',
      'update',
      'delete',
      'approve',
      'reject',
      'login',
      'logout',
      'export',
      'import',
    ]).notNull(),
    user_id: char('user_id', { length: 36 }),
    entity_type: varchar('entity_type', { length: 100 }).notNull(),
    entity_id: varchar('entity_id', { length: 100 }).notNull(),
    previous_data: json('previous_data'),
    new_data: json('new_data'),
    ip_address: varchar('ip_address', { length: 45 }),
    user_agent: text('user_agent'),
    occurred_at: datetime('occurred_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index('idx_audit_action').on(t.action),
    index('idx_audit_user').on(t.user_id),
    index('idx_audit_entity').on(t.entity_type, t.entity_id),
    index('idx_audit_occurred_at').on(t.occurred_at),

    foreignKey({
      name: 'fk_audit_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)

// ---------------------------------------------------------------------------
// Auth.js tables
// ---------------------------------------------------------------------------

export const accounts = mysqlTable(
  'accounts',
  {
    user_id: char('user_id', { length: 36 }).notNull(),
    type: varchar('type', { length: 50 }).notNull(),
    provider: varchar('provider', { length: 100 }).notNull(),
    provider_account_id: varchar('provider_account_id', { length: 200 }).notNull(),
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: int('expires_at'),
    token_type: varchar('token_type', { length: 100 }),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: varchar('session_state', { length: 255 }),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.provider_account_id] }),
    index('idx_accounts_user').on(t.user_id),
    foreignKey({
      name: 'fk_accounts_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
  ]
)

export const sessions = mysqlTable(
  'sessions',
  {
    session_token: varchar('session_token', { length: 255 }).primaryKey(),
    user_id: char('user_id', { length: 36 }).notNull(),
    expires: datetime('expires', { fsp: 3, mode: 'date' }).notNull(),
  },
  (t) => [
    index('idx_sessions_user').on(t.user_id),
    foreignKey({
      name: 'fk_sessions_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
  ]
)

export const verificationTokens = mysqlTable(
  'verification_tokens',
  {
    identifier: varchar('identifier', { length: 255 }).notNull(),
    token: varchar('token', { length: 255 }).notNull(),
    expires: datetime('expires', { fsp: 3, mode: 'date' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })]
)

// ---------------------------------------------------------------------------
// Presence (admin dashboard "who is online")
// ---------------------------------------------------------------------------

/**
 * Operational heartbeat — deliberately NOT an audited table: one row per user,
 * upserted at most once per throttle window from the (shell) layout. Auditing it
 * would flood audit_logs with non-business noise. last_seen_at is written with
 * CURRENT_TIMESTAMP(3) (DB clock, UTC) so the online window never depends on the
 * app server's clock.
 */
export const userPresence = mysqlTable(
  'user_presence',
  {
    user_id: char('user_id', { length: 36 }).primaryKey(),
    last_seen_at: datetime('last_seen_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index('idx_user_presence_last_seen').on(t.last_seen_at),
    foreignKey({
      name: 'fk_user_presence_user',
      columns: [t.user_id],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
  ]
)

// ---------------------------------------------------------------------------
// External access tokens (Admin-issued, read-only AI/automation queries)
// ---------------------------------------------------------------------------

/**
 * SECURITY: only the SHA-256 HASH of the secret is stored — the plaintext token is
 * shown exactly once at creation and can never be recovered from the DB. Lookup is
 * by hash equality (unique index); a DB dump leaks no usable credentials.
 * expires_at is capped at creation + 7 days by the service; expired rows are
 * invisible to auth immediately and hard-deleted 3 days after expiry (lazy purge).
 */
export const apiAccessTokens = mysqlTable(
  'api_access_tokens',
  {
    id: char('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 100 }).notNull(),
    description: varchar('description', { length: 255 }),
    /** First chars of the plaintext token — display-only identification aid. */
    token_prefix: varchar('token_prefix', { length: 16 }).notNull(),
    token_hash: char('token_hash', { length: 64 }).notNull(),
    expires_at: datetime('expires_at', { fsp: 3, mode: 'date' }).notNull(),
    last_used_at: datetime('last_used_at', { fsp: 3, mode: 'date' }),
    created_at: datetime('created_at', { fsp: 3, mode: 'date' })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    created_by_id: char('created_by_id', { length: 36 }),
  },
  (t) => [
    unique('uniq_api_access_tokens_hash').on(t.token_hash),
    index('idx_api_access_tokens_expires').on(t.expires_at),
    foreignKey({
      name: 'fk_api_access_tokens_created_by',
      columns: [t.created_by_id],
      foreignColumns: [users.id],
    }).onDelete('set null'),
  ]
)
