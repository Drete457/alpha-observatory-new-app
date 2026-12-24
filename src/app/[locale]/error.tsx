'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { toast } from '@/components/ui/use-toast'

export default function LocaleError({
  error,
  reset,
}: Readonly<{
  error: Error & { digest?: string }
  reset: () => void
}>) {
  const t = useTranslations('errors')

  // Report once per mounted error (toasts must not stack on re-renders).
  const reported = React.useRef(false)
  React.useEffect(() => {
    if (!reported.current) {
      reported.current = true
      toast({
        variant: 'destructive',
        title: t('unexpected_title'),
        description: error.digest
          ? t('unexpected_description_ref', { digest: error.digest })
          : t('unexpected_description'),
      })
    }
  }, [error.digest, t])

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t('boundary_title')}</h1>
      <p className="max-w-md text-center text-sm text-muted-foreground">
        {error.digest
          ? t('boundary_description_ref', { digest: error.digest })
          : t('boundary_description')}
      </p>
      <button
        type="button"
        onClick={reset}
        className="rounded-md border px-4 py-2 text-sm hover:bg-accent"
      >
        {t('try_again')}
      </button>
    </main>
  )
}
