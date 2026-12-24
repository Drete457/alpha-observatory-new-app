/** Wire DTO for the admin-only dashboard overview (all timestamps ISO-8601 UTC). */

export interface OnlineUserDTO {
  id: string
  full_name: string
  email: string
  role_name: string | null
  image: string | null
  last_seen_at: string
}

export interface RecentActivityDTO {
  id: string
  title: string
  type_name: string | null
  activity_date: string
}

export interface DashboardOverviewDTO {
  generated_at: string
  /** UTC calendar-month boundaries used for the "this month" counters. */
  month_start: string
  users: {
    total: number
    active: number
    inactive: number
    suspended: number
    new_this_month: number
  }
  pending: {
    total: number
    oldest_submitted_at: string | null
  }
  activities: {
    total: number
    this_month: number
    participants_this_month: number
  }
  reception: {
    total: number
    this_month: number
  }
  audit: {
    total: number
    last_24h: number
    latest_at: string | null
  }
  online: {
    window_minutes: number
    users: OnlineUserDTO[]
  }
  health: {
    database: 'ok' | 'down'
    db_latency_ms: number | null
    uptime_seconds: number
    node_version: string
    app_version: string
    environment: string
    memory_rss_mb: number
  }
  recent_activities: RecentActivityDTO[]
}
