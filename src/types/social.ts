/**
 * Social networks (catalog + per-user entries).
 *
 * Design contract (product decision): the catalog in settings_social_networks is
 * APPEND-ONLY — networks can be added and (de)activated, never deleted or renamed.
 * user_social rows store the platform NAME as a durable snapshot, so historical
 * handles keep their meaning after a network is deactivated.
 */

/** Row shape of settings_social_networks. */
export interface SocialNetwork {
  id: string
  name: string
  is_active: boolean
  created_at: Date
  created_by_id: string | null
}

/** Admin list row: usage = how many user_social rows reference this platform name. */
export interface SocialNetworkWithUsage {
  id: string
  name: string
  is_active: boolean
  created_at: string
  users_count: number
}

/** Normalized submission entry (handle is ALWAYS non-empty — blanks are dropped). */
export interface SocialEntry {
  platform: string
  handle: string
}

/** Stored user_social row surfaced on the user DTO / detail card. */
export interface UserSocialEntry {
  id: string
  platform: string
  handle: string
}

/**
 * Form-side entry: the handle MAY be blank while editing — a selected network with
 * an empty handle is silently NOT saved (product rule), never a validation error.
 */
export interface SocialFormEntry {
  platform: string
  handle: string
}
