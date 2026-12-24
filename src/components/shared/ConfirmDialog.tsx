'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Loader2 } from 'lucide-react'

export function ConfirmDialog({
  open,
  onOpenChange,
  entityName,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  entityName: string
  onConfirm: () => void | Promise<void>
}) {
  const t = useTranslations('table')
  const [pending, setPending] = React.useState(false)

  const handleConfirm = async () => {
    setPending(true)
    try {
      await onConfirm()
    } finally {
      setPending(false)
      onOpenChange(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('confirm_title')}</DialogTitle>
          <DialogDescription>{t('confirm_delete_description', { entityName })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {t('cancel')}
          </Button>
          <Button variant="destructive" disabled={pending} onClick={handleConfirm}>
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            {t('confirm_delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
