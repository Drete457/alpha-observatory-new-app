'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { toast } from '@/components/ui/use-toast'
import type { UserDTO } from '@/types/user'
import { deleteUserAction } from '../actions/users.actions'

export function UserDeleteDialog({
  user,
  onOpenChange,
  onDeleted,
}: {
  user: UserDTO | null
  onOpenChange: (open: boolean) => void
  onDeleted: () => void
}) {
  const t = useTranslations('users')
  const [submitting, setSubmitting] = useState(false)

  // ActionResult error codes → localized titles (UI Error Display: error toasts persist
  // until dismissed — the use-toast facade's destructive variant).

  const handleConfirm = async () => {
    if (!user || submitting) return
    setSubmitting(true)
    try {
      const result = await deleteUserAction({ id: user.id })
      if (result.success) {
        toast({ title: t('delete.success.title'), description: user.full_name })
        onDeleted()
      } else {
        const errorKey = `delete.errors.${result.error.code}`
        toast({
          variant: 'destructive',
          title: t.has(errorKey) ? t(errorKey) : t('delete.errors.generic'),
          description: result.error.message,
        })
        if (result.error.code !== 'INTERNAL_ERROR') {
          // A predictable rejection (guards/duplicate) — keep dialog closed by the
          // ConfirmDialog finally-block; the row stays visible after the invalidate.
          onDeleted()
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ConfirmDialog
      open={user !== null}
      onOpenChange={(open) => {
        if (!submitting) onOpenChange(open)
      }}
      entityName={user?.full_name ?? ''}
      onConfirm={handleConfirm}
    />
  )
}
