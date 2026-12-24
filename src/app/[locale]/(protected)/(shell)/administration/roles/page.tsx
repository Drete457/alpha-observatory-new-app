import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Link, redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { RoleManager } from '@/features/administration/components/role-manager'
import { ArrowLeft } from 'lucide-react'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'administration' })
  return { title: t('roles.meta_title') }
}

export default async function AdministrationRolesPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    redirect({ href: '/login', locale })
    return null
  }

  const t = await getTranslations('administration')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/administration"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_administration')}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{t('roles.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('roles.description')}</p>
      </div>

      <RoleManager canEdit={session.permissions.includes('settings.manage')} />
    </div>
  )
}
