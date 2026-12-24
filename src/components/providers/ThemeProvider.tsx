'use client'

import { ThemeProvider as NextThemesProvider } from 'next-themes'
import type { ReactNode } from 'react'

/**
 * App-wide color scheme provider (next-themes). Default = "system"; an explicit
 * light/dark override persists in localStorage under "theme" and is applied before
 * paint by the inline script in the locale layout (no flash of the wrong scheme).
 *
 * - attribute="class": shadcn tokens switch via the `.dark` custom variant.
 * - enableColorScheme: keeps `color-scheme` on <html> (native scrollbars, form
 *   controls, canvas) in sync with the resolved theme.
 * - disableTransitionOnChange: avoids a half-styled frame while tokens swap.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      enableColorScheme
      disableTransitionOnChange
      storageKey="theme"
    >
      {children}
    </NextThemesProvider>
  )
}
