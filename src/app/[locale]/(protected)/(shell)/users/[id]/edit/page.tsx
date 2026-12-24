import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { Link, redirect } from '@/i18n/navigation'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { ArrowLeft } from 'lucide-react'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getUserDetail, getUserFormOptions } from '@/features/users/services/user.service'
import { UserForm } from '@/features/users/components/user-form'
import { dtoToFormValues } from '@/features/users/lib/display'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string; id: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'users' })
  return { title: t('edit.meta_title') }
}

export default async function EditUserPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string; id: string }>
}>) {
  const { locale, id } = await params
  setRequestLocale(locale)
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    redirect({ href: '/login', locale })
    return null
  }
  if (!session.permissions.includes('users.write')) {
    redirect({ href: '/users', locale })
    return null
  }

  const [detail, optionsResult] = await Promise.all([getUserDetail(id), getUserFormOptions()])
  if (!detail.success) {
    if (detail.error.code === 'NOT_FOUND') {
      notFound()
      return null
    }
    throw new Error(`users/[id]/edit load failed: ${detail.error.code}`)
  }
  if (!optionsResult.success) {
    throw new Error(`users/[id]/edit options failed: ${optionsResult.error.code}`)
  }

  const t = await getTranslations('users')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href={`/users/${id}`}
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_record')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t('edit.title')}</h1>
      </div>

      <Card className="max-w-3xl">
        <CardHeader className="sr-only">{t('edit.title')}</CardHeader>
        <CardContent>
          <UserForm
            mode="edit"
            userId={id}
            options={optionsResult.data}
            initialValues={dtoToFormValues(detail.data)}
            image={detail.data.image}
          />
        </CardContent>
      </Card>
    </div>
  )
}
