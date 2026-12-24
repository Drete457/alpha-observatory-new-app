import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { listPending } from '@/features/approvals/services/approval.service'
import { ApprovalsView } from '@/features/approvals/components/approvals-view'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'approvals' })
  return { title: t('meta_title') }
}

export default async function ApprovalsPage({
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
  if (!session.permissions.includes('approvals.review')) {
    // Deep-link without the key (proxy passes tier 3 on session alone): bounce home.
    redirect({ href: '/dashboard', locale })
    return null
  }

  const pageResult = await listPending({}, {})
  // Unreachable after the explicit approvals.review check — surface via the locale
  // error boundary (digest logged server-side, no leak to the client).
  if (!pageResult.success) {
    throw new Error(`approvals page load failed: ${pageResult.error.code}`)
  }

  const t = await getTranslations('approvals')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <ApprovalsView
        initialPage={pageResult.data}
        canApprove={session.permissions.includes('approvals.approve')}
        canReject={session.permissions.includes('approvals.reject')}
        locale={locale}
      />
    </div>
  )
}
