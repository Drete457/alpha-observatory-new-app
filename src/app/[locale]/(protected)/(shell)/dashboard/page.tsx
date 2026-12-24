import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { PermissionGate } from '@/components/shared/PermissionGate'
import { auth } from '@/server/auth/config'
import { roleRepository } from '@/server/repositories/role.repository'
import { getSessionUserStatus } from '@/server/auth/queries'
import { getDashboardOverview } from '@/features/dashboard/services/dashboard.service'
import { AdminOverview } from '@/features/dashboard/components/AdminOverview'

// cacheComponents: session + DB reads → blocking dynamic render.
export const instant = false

export default async function DashboardPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)

  await connection()

  const t = await getTranslations('dashboard')
  const session = await auth()
  // The (shell) layout already guaranteed an active session; re-read for the fresh role.
  const fresh = session?.user?.id ? await getSessionUserStatus(session.user.id) : null
  const role = fresh ? await roleRepository.getRoleById(fresh.role_id) : null

  // Admin overview is permission-gated INSIDE the service (dashboard.overview);
  // non-admins simply get a failure result and see the personal dashboard only.
  const overview = await getDashboardOverview({})

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('welcome', { name: session?.user?.full_name || '' })}</CardTitle>
          <CardDescription>{t('account_summary')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="secondary">{role?.name ?? '—'}</Badge>
          <Badge>{fresh?.status ?? '—'}</Badge>
          <PermissionGate permission="users.write">
            <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200">
              {t('write_access')}
            </Badge>
          </PermissionGate>
        </CardContent>
      </Card>

      {overview.success ? <AdminOverview initial={overview.data} /> : null}
    </div>
  )
}
