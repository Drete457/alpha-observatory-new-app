'use client'

import { useQuery } from '@tanstack/react-query'
import { useFormatter, useTranslations } from 'next-intl'
import {
  Activity,
  CalendarDays,
  ClipboardCheck,
  Database,
  ScrollText,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Link } from '@/i18n/navigation'
import type { DashboardOverviewDTO } from '@/types/dashboard'
import { dashboardOverviewAction } from '../actions/dashboard.actions'

const OVERVIEW_QUERY_KEY = ['dashboard-overview'] as const
/** Live-ish overview: poll while the tab is visible (server RBAC re-checked per call). */
const POLL_MS = 30_000

function StatCard({
  icon: Icon,
  label,
  value,
  detail,
  href,
}: Readonly<{
  icon: LucideIcon
  label: string
  value: string
  detail?: string
  href?: string
}>) {
  const body = (
    <Card className="h-full transition-colors group-hover/stat:ring-primary/40">
      <CardHeader>
        <CardDescription className="flex items-center gap-2">
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {label}
        </CardDescription>
        <CardTitle className="text-3xl font-semibold tabular-nums">{value}</CardTitle>
      </CardHeader>
      {detail ? (
        <CardContent className="text-xs text-muted-foreground">{detail}</CardContent>
      ) : null}
    </Card>
  )
  return href ? (
    <Link href={href} className="group/stat block h-full">
      {body}
    </Link>
  ) : (
    <div className="group/stat h-full">{body}</div>
  )
}

function HealthRow({ label, value }: Readonly<{ label: string; value: React.ReactNode }>) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  )
}

export interface AdminOverviewProps {
  initial: DashboardOverviewDTO
}

export function AdminOverview({ initial }: AdminOverviewProps) {
  const t = useTranslations('dashboard.overview')
  const format = useFormatter()

  const query = useQuery({
    queryKey: OVERVIEW_QUERY_KEY,
    queryFn: async () => {
      const result = await dashboardOverviewAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
    initialData: initial,
    refetchInterval: POLL_MS,
  })

  const data = query.data ?? initial
  const generatedAt = new Date(data.generated_at)
  const monthLabel = format.dateTime(new Date(data.month_start), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  const n = (value: number) => format.number(value)
  const dbOk = data.health.database === 'ok'

  const uptime = t('health.uptime_value', {
    days: Math.floor(data.health.uptime_seconds / 86_400),
    hours: Math.floor((data.health.uptime_seconds % 86_400) / 3_600),
    minutes: Math.floor((data.health.uptime_seconds % 3_600) / 60),
  })

  return (
    <section aria-label={t('section_label')} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">{t('heading')}</h2>
        <p className="text-xs text-muted-foreground" suppressHydrationWarning>
          {t('generated_at', {
            time: format.dateTime(generatedAt, {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          })}
        </p>
      </div>

      {/* Stat grid: auto-fit tracks, no media queries needed (css-layout guide). */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-4">
        <StatCard
          icon={Users}
          label={t('stats.users_total')}
          value={n(data.users.total)}
          detail={t('stats.users_detail', {
            active: n(data.users.active),
            inactive: n(data.users.inactive),
            suspended: n(data.users.suspended),
          })}
          href="/users"
        />
        <StatCard
          icon={ClipboardCheck}
          label={t('stats.pending')}
          value={n(data.pending.total)}
          detail={
            data.pending.oldest_submitted_at
              ? t('stats.pending_oldest', {
                  date: format.dateTime(new Date(data.pending.oldest_submitted_at), {
                    dateStyle: 'medium',
                  }),
                })
              : t('stats.pending_none')
          }
          href="/approvals"
        />
        <StatCard
          icon={CalendarDays}
          label={t('stats.activities_total')}
          value={n(data.activities.total)}
          detail={t('stats.activities_month', {
            month: monthLabel,
            count: n(data.activities.this_month),
            participants: n(data.activities.participants_this_month),
          })}
          href="/activities"
        />
        <StatCard
          icon={Sparkles}
          label={t('stats.reception_total')}
          value={n(data.reception.total)}
          detail={t('stats.reception_month', {
            month: monthLabel,
            count: n(data.reception.this_month),
          })}
          href="/reception"
        />
        <StatCard
          icon={Activity}
          label={t('stats.new_users_month')}
          value={n(data.users.new_this_month)}
          detail={t('stats.new_users_month_detail', { month: monthLabel })}
        />
        <StatCard
          icon={ScrollText}
          label={t('stats.audit_total')}
          value={n(data.audit.total)}
          detail={t('stats.audit_24h', { count: n(data.audit.last_24h) })}
          href="/logs"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Who is online */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {t('online.title')}
              <Badge variant="secondary" className="tabular-nums">
                {n(data.online.users.length)}
              </Badge>
            </CardTitle>
            <CardDescription>
              {t('online.window_hint', { minutes: data.online.window_minutes })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.online.users.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('online.empty')}</p>
            ) : (
              <ul className="flex flex-col divide-y">
                {data.online.users.map((u) => (
                  <li key={u.id} className="flex items-center gap-3 py-2">
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full bg-emerald-500"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{u.full_name}</p>
                      <p className="truncate text-xs text-muted-foreground">{u.email}</p>
                    </div>
                    {u.role_name ? <Badge variant="secondary">{u.role_name}</Badge> : null}
                    <span
                      className="shrink-0 text-xs text-muted-foreground tabular-nums"
                      suppressHydrationWarning
                    >
                      {format.relativeTime(new Date(u.last_seen_at), generatedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Application health */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Database className="size-4" aria-hidden="true" />
              {t('health.title')}
              <Badge
                className={
                  dbOk
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
                    : 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
                }
              >
                {dbOk ? t('health.status_ok') : t('health.status_down')}
              </Badge>
            </CardTitle>
            <CardDescription>{t('health.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <HealthRow
                label={t('health.database')}
                value={
                  dbOk
                    ? t('health.db_latency', { ms: data.health.db_latency_ms ?? 0 })
                    : t('health.status_down')
                }
              />
              <HealthRow label={t('health.uptime')} value={uptime} />
              <HealthRow label={t('health.app_version')} value={data.health.app_version} />
              <HealthRow label={t('health.node_version')} value={data.health.node_version} />
              <HealthRow label={t('health.environment')} value={data.health.environment} />
              <HealthRow
                label={t('health.memory')}
                value={t('health.memory_value', { mb: n(data.health.memory_rss_mb) })}
              />
            </dl>
          </CardContent>
        </Card>
      </div>

      {/* Recent activities strip */}
      <Card>
        <CardHeader>
          <CardTitle>{t('recent.title')}</CardTitle>
          <CardDescription>{t('recent.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {data.recent_activities.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('recent.empty')}</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {data.recent_activities.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <Link
                    href={`/activities/${a.id}`}
                    className="min-w-0 flex-1 truncate font-medium hover:underline"
                  >
                    {a.title}
                  </Link>
                  {a.type_name ? <Badge variant="secondary">{a.type_name}</Badge> : null}
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {format.dateTime(new Date(a.activity_date), { dateStyle: 'medium' })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
