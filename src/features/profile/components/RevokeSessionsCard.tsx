'use client'

/**
 * "Sign out everywhere". Bumps users.session_version via the
 * self-service action; EVERY session cookie of this account (including this browser's)
 * stops validating on the next request → we send the user straight to /login.
 */
import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Loader2, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/components/ui/use-toast'
import { useRouter } from '@/i18n/navigation'
import { revokeMySessionsAction } from '../actions/profile.actions'

export function RevokeSessionsCard() {
  const t = useTranslations('profile.sessions')
  const tc = useTranslations('table')
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)

  const revoke = async () => {
    setPending(true)
    try {
      const result = await revokeMySessionsAction()
      if (!result.success) {
        toast({ title: t('error'), variant: 'destructive' })
        setPending(false)
        setConfirming(false)
        return
      }
      toast({ title: t('success') })
      // Our own cookie is dead too — go to login (server guard clears it on the way).
      router.push('/login')
      router.refresh()
    } catch {
      toast({ title: t('error'), variant: 'destructive' })
      setPending(false)
      setConfirming(false)
    }
  }

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle className="text-base">{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={() => setConfirming(true)}>
          <LogOut className="size-4" aria-hidden="true" />
          {t('button')}
        </Button>
      </CardContent>

      <Dialog open={confirming} onOpenChange={(next) => !pending && setConfirming(next)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('confirm_title')}</DialogTitle>
            <DialogDescription>{t('confirm_description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setConfirming(false)}>
              {tc('cancel')}
            </Button>
            <Button variant="destructive" disabled={pending} onClick={() => void revoke()}>
              {pending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t('confirm_action')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
