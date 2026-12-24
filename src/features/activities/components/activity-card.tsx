'use client'

import { useLocale, useTranslations } from 'next-intl'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Link } from '@/i18n/navigation'
import { Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { ActivityDTO, ActivityParticipantDTO } from '@/types/activity'
import { formatDate } from '@/features/users/lib/display'
import { ActivityDeleteDialog } from './activity-delete-dialog'
import { ParticipantManager } from './participant-manager'

export interface ActivityCardProps {
  activity: ActivityDTO
  participants: ActivityParticipantDTO[]
  userOptions: Array<{ id: string; full_name: string }>
  canWrite: boolean
  canDelete: boolean
}

export function ActivityCard({
  activity,
  participants,
  userOptions,
  canWrite,
  canDelete,
}: ActivityCardProps) {
  const t = useTranslations('activities')
  const locale = useLocale()
  const [deleteOpen, setDeleteOpen] = useState(false)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{activity.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('detail.activity_date')}: {formatDate(activity.activity_date, locale)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canWrite ? (
            <Link
              href={`/activities/${activity.id}/edit`}
              className={buttonVariants({ variant: 'outline' })}
            >
              <Pencil aria-hidden="true" />
              {t('actions.edit')}
            </Link>
          ) : null}
          {canDelete ? (
            <Button
              variant="destructive"
              onClick={() => setDeleteOpen(true)}
              aria-label={t('actions.delete')}
            >
              <Trash2 aria-hidden="true" />
              {t('actions.delete')}
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader className="sr-only">{t('detail.card_title')}</CardHeader>
        <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {t('detail.type')}
            </p>
            <Badge variant="secondary" className="mt-1">
              {activity.activity_type.name}
            </Badge>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {t('detail.participants_count')}
            </p>
            <p className="mt-1">{activity.participants_count}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {t('detail.created_at')}
            </p>
            <p className="mt-1">{formatDate(activity.created_at, locale)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {t('detail.updated_at')}
            </p>
            <p className="mt-1">{formatDate(activity.updated_at, locale)}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {t('detail.notes')}
            </p>
            <p className="mt-1 whitespace-pre-line">{activity.notes || '—'}</p>
          </div>
        </CardContent>
      </Card>

      <ParticipantManager
        activityId={activity.id}
        initialRoster={participants}
        userOptions={userOptions}
        canWrite={canWrite}
      />

      <ActivityDeleteDialog
        activity={deleteOpen ? activity : null}
        onOpenChange={setDeleteOpen}
        onDeleted={() => setDeleteOpen(false)}
      />
    </div>
  )
}
