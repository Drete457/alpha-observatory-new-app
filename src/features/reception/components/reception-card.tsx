'use client'

import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Link } from '@/i18n/navigation'
import { ArrowLeft } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { ReceptionEntryDTO } from '@/types/reception'
import { dtoToDetailRows } from '../lib/display'

export interface ReceptionCardProps {
  entry: ReceptionEntryDTO
  locale: string
}

export function ReceptionCard({ entry, locale }: ReceptionCardProps) {
  const t = useTranslations('reception')
  const rows = dtoToDetailRows(entry, locale)
  const title = entry.user?.full_name || entry.visitor_name || t('detail.title_fallback')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/reception"
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_list')}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {entry.user ? (
            <Badge>{t('kind.registered')}</Badge>
          ) : (
            <Badge variant="secondary">{t('kind.visitor')}</Badge>
          )}
        </div>
      </div>

      <Card className="max-w-3xl">
        <CardHeader className="sr-only">{t('detail.title')}</CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            {rows.map((row) => (
              <div key={row.key} className={row.key === 'notes' ? 'sm:col-span-2' : undefined}>
                <dt className="text-muted-foreground">{t(`detail.${row.key}`)}</dt>
                <dd className="mt-0.5 whitespace-pre-wrap">{row.value}</dd>
              </div>
            ))}
            <div>
              <dt className="text-muted-foreground">{t('detail.created_by')}</dt>
              <dd className="mt-0.5">
                {entry.created_by.id ? (
                  <Link
                    href={`/users/${entry.created_by.id}`}
                    className="text-primary hover:underline"
                  >
                    {entry.created_by.full_name}
                  </Link>
                ) : (
                  entry.created_by.full_name
                )}
              </dd>
            </div>
            {entry.user ? (
              <div>
                <dt className="text-muted-foreground">{t('detail.user')}</dt>
                <dd className="mt-0.5">
                  <Link href={`/users/${entry.user.id}`} className="text-primary hover:underline">
                    {entry.user.full_name}
                  </Link>
                </dd>
              </div>
            ) : null}
          </dl>
        </CardContent>
      </Card>
    </div>
  )
}
