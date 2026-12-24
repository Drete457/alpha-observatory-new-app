'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { toast } from '@/components/ui/use-toast'
import type { ActivityDTO } from '@/types/activity'
import { deleteActivityAction } from '../actions/activity.actions'

export function ActivityDeleteDialog({
  activity,
  onOpenChange,
  onDeleted,
}: {
  activity: ActivityDTO | null
  onOpenChange: (open: boolean) => void
  onDeleted: () => void
}) {
  const t = useTranslations('activities')
  const [submitting, setSubmitting] = useState(false)

  const handleConfirm = async () => {
    if (!activity || submitting) return
    setSubmitting(true)
    try {
      const result = await deleteActivityAction({ id: activity.id })
      if (result.success) {
        toast({ title: t('delete.success.title'), description: activity.title })
        onDeleted()
      } else {
        const errorKey = `delete.errors.${result.error.code}`
        toast({
          variant: 'destructive',
          title: t.has(errorKey) ? t(errorKey) : t('delete.errors.generic'),
          description: result.error.message,
        })
        if (result.error.code !== 'INTERNAL_ERROR') {
          onDeleted()
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ConfirmDialog
      open={activity !== null}
      onOpenChange={(open) => {
        if (!submitting) onOpenChange(open)
      }}
      entityName={activity?.title ?? ''}
      onConfirm={handleConfirm}
    />
  )
}
