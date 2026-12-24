'use client'

import * as React from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { usePathname, useRouter } from '@/i18n/navigation'
import { routing, type AppLocale } from '@/i18n/routing'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Languages } from 'lucide-react'

const LABELS: Record<AppLocale, string> = {
  en: 'English',
  it: 'Italiano',
  es: 'Español',
  tr: 'Türkçe',
}

export function LocaleSwitcher() {
  const t = useTranslations('nav')
  const locale = useLocale()
  const router = useRouter()
  const pathname = usePathname()

  const handleChange = (next: string | null) => {
    if (!routing.locales.includes(next as AppLocale) || next === locale) return
    // Mirror the preference client-side (middleware sets NEXT_LOCALE on navigation; this
    // covers same-SPA switches) then navigate preserving the current page.
    document.cookie = `NEXT_LOCALE=${next};path=/;max-age=31536000;samesite=lax`
    router.replace(pathname, { locale: next as AppLocale })
  }

  return (
    <div className="flex items-center gap-1.5">
      <Languages className="size-4 text-muted-foreground" aria-hidden="true" />
      <Select
        value={locale}
        onValueChange={handleChange}
        items={routing.locales.map((value) => ({ value, label: LABELS[value] }))}
      >
        <SelectTrigger size="sm" aria-label={t('locale_switcher')} className="w-[7.5rem]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {routing.locales.map((value) => (
            <SelectItem key={value} value={value}>
              {LABELS[value]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
