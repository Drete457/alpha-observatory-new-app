import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getUserFormOptions, listUsers } from '@/features/users/services/user.service'
import { UsersView } from '@/features/users/components/users-view'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'users' })
  return { title: t('meta_title') }
}

export default async function UsersPage({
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
  if (!session.permissions.includes('users.read')) {
    // Deep-link without the key (proxy passes tier 3 on session alone): bounce home.
    redirect({ href: '/dashboard', locale })
    return null
  }

  const [pageResult, optionsResult] = await Promise.all([listUsers({}, {}), getUserFormOptions()])
  // Should be unreachable after the explicit users.read check — surface via the
  // locale error boundary (digest logged server-side, no leak to the client).
  if (!pageResult.success) {
    throw new Error(`users page load failed: ${pageResult.error.code}`)
  }
  if (!optionsResult.success) {
    throw new Error(`users page options failed: ${optionsResult.error.code}`)
  }

  const t = await getTranslations('users')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <UsersView
        initialPage={pageResult.data}
        canWrite={session.permissions.includes('users.write')}
        canDelete={session.permissions.includes('users.delete')}
        canExport={session.permissions.includes('exports.csv')}
        locale={locale}
        roleOptions={optionsResult.data.roles}
        countryOptions={optionsResult.data.countries}
      />
    </div>
  )
}
