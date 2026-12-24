import type { Metadata, Viewport } from 'next'
import { notFound } from 'next/navigation'
import { hasLocale, NextIntlClientProvider } from 'next-intl'
import { setRequestLocale } from 'next-intl/server'
import { Geist, Geist_Mono } from 'next/font/google'
import { routing } from '@/i18n/routing'
import { Toaster } from '@/components/ui/sonner'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { ThemeProvider } from '@/components/providers/ThemeProvider'
import '../globals.css'

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
})

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
})

export const metadata: Metadata = {
  title: 'Alpha Observatory',
  description: 'Secure local-first rebuild — foundation scaffold',
}

// Dark mode (dark-mode guide): declare BOTH schemes before first paint so the browser
// themes its canvas/scrollbars/form controls early (FOUC prevention). next-themes keeps
// this meta in sync with the stored override ("light dark" = follow the system).
export const viewport: Viewport = {
  colorScheme: 'light dark',
}

/**
 * next-themes FOUC script, executed before paint (NOT module/defer). Reads the stored
 * override from localStorage and applies it to <html> + the color-scheme meta.
 * `attribute="class"` drives the shadcn `.dark` tokens; `enableColorScheme` keeps native
 * UI in sync. Without JS the site follows the system preference — nothing breaks.
 */
const THEME_INIT_SCRIPT = `!(function(){try{var d=document.documentElement,m=document.querySelector('meta[name="color-scheme"]'),e=localStorage.getItem('theme')||'system',t=e==='system'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):e;d.classList.remove('light','dark');d.classList.add(t);d.style.colorScheme=t;if(m){m.setAttribute('content',e==='system'?'light dark':t)}}catch(n){}})();`

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }))
}

export default async function LocaleLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) {
    notFound()
  }
  // Required for static rendering with cacheComponents: pin the locale for the whole tree.
  setRequestLocale(locale)

  return (
    <html
      lang={locale}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* FOUC guard: must run inline, immediately after the color-scheme meta. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col">
        {/* Theme provider (client) — wraps everything so the Toaster can follow it too. */}
        <ThemeProvider>
          {/* TanStack Query — client-side fetching lives behind this provider. */}
          <QueryProvider>
            <NextIntlClientProvider>{children}</NextIntlClientProvider>
          </QueryProvider>
          {/* Toast system (success 3s auto-dismiss; errors manual dismiss — see use-toast). */}
          <Toaster position="top-right" />
        </ThemeProvider>
      </body>
    </html>
  )
}
