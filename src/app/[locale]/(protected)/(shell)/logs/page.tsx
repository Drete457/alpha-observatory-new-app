import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getLogFilterOptions, listAuditLogs } from '@/features/logs/services/audit-log.service'
import { AuditLogTable } from '@/features/logs/components/AuditLogTable'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'logs' })
  return { title: t('meta_title') }
}

export default async function LogsPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)
  // Request-time render before cookie/crypto/DB access (Next 16 cacheComponents).
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    redirect({ href: '/login', locale })
    return null
  }
  if (!session.permissions.includes('logs.read')) {
    // Deep-link without the key (proxy passes tier 3 on session alone): bounce home.
    redirect({ href: '/dashboard', locale })
    return null
  }

  const [pageResult, optionsResult] = await Promise.all([
    listAuditLogs({}, {}),
    getLogFilterOptions(),
  ])
  // Should be unreachable after the explicit logs.read check — surface via the locale
  // error boundary (digest logged server-side, no leak to the client).
  if (!pageResult.success || !optionsResult.success) {
    throw new Error(`logs page load failed: ${pageResult.success ? 'options' : 'page'}`)
  }

  const t = await getTranslations('logs')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <AuditLogTable
        initialPage={pageResult.data}
        initialOptions={optionsResult.data}
        locale={locale}
      />
    </div>
  )
}
