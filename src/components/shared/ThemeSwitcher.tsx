'use client'

/**
 * Three-state color scheme control (dark-mode-toggle guide): Light / Dark / System.
 * "System" is the default (no stored value) and the option list labels it with the
 * currently resolved scheme to reduce cognitive load. A deliberate control like this
 * belongs in the chrome next to the locale switcher; the mounted guard keeps SSR and
 * first client paint identical (the pre-paint inline script already themed <html>).
 */
import * as React from 'react'
import { useTheme } from 'next-themes'
import { useTranslations } from 'next-intl'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Monitor, Moon, Sun } from 'lucide-react'

const OPTIONS = [
  { value: 'light', Icon: Sun },
  { value: 'dark', Icon: Moon },
  { value: 'system', Icon: Monitor },
] as const

/** Hydration-safe "mounted" flag: server snapshot false, client snapshot true. */
const subscribeNoop = () => () => {}

export function ThemeSwitcher() {
  const t = useTranslations('nav.theme')
  const { theme, setTheme, resolvedTheme } = useTheme()
  // SSR renders the system default; the client snapshot flips once — no effect needed.
  const mounted = React.useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false
  )

  const current = mounted ? (theme ?? 'system') : 'system'
  const labelFor = (value: (typeof OPTIONS)[number]['value']) =>
    value === 'system'
      ? t('system_resolved', {
          scheme: mounted && resolvedTheme === 'dark' ? t('dark') : t('light'),
        })
      : t(value)
  const items = OPTIONS.map(({ value }) => ({ value, label: labelFor(value) }))

  return (
    <Select
      value={current}
      onValueChange={(value) => {
        if (value) setTheme(String(value))
      }}
      items={items}
    >
      <SelectTrigger size="sm" aria-label={t('label')} className="w-auto gap-1.5">
        {/* Icon mirrors the stored choice (system = monitor); value text stays visible
            so the control is self-describing at a glance. */}
        {current === 'dark' ? (
          <Moon className="size-4" aria-hidden="true" />
        ) : current === 'light' ? (
          <Sun className="size-4" aria-hidden="true" />
        ) : (
          <Monitor className="size-4" aria-hidden="true" />
        )}
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {OPTIONS.map(({ value, Icon }) => (
          <SelectItem key={value} value={value}>
            <Icon className="size-4" aria-hidden="true" />
            {labelFor(value)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
