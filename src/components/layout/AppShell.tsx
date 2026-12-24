'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { Link, usePathname } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import { NAV_ITEMS } from './nav-items'
import { LocaleSwitcher } from '@/components/shared/LocaleSwitcher'
import { ThemeSwitcher } from '@/components/shared/ThemeSwitcher'
import { UserMenu } from './UserMenu'
import { MenuIcon } from 'lucide-react'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'

export interface ShellUser {
  name: string
  email: string
  image: string | null
}

function NavLinks({ allowedKeys, onNavigate }: { allowedKeys: string[]; onNavigate?: () => void }) {
  const t = useTranslations('nav')
  const pathname = usePathname()
  const items = NAV_ITEMS.filter((item) => item.available && allowedKeys.includes(item.permission))

  return (
    <nav aria-label={t('primary_label')} className="flex flex-col gap-1">
      {items.map((item) => {
        const Icon = item.icon
        const isActive = pathname === item.href || pathname.startsWith(`${item.href}/`)
        return (
          <Link
            key={item.key}
            href={item.href}
            onClick={onNavigate}
            aria-current={isActive ? 'page' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              isActive
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            {t(item.key)}
          </Link>
        )
      })}
    </nav>
  )
}

export function AppShell({
  user,
  allowedKeys,
  locale,
  children,
}: Readonly<{
  user: ShellUser
  allowedKeys: string[]
  locale: string
  children: React.ReactNode
}>) {
  const t = useTranslations('nav')
  const tCommon = useTranslations('common')
  const [drawerOpen, setDrawerOpen] = React.useState(false)
  const closeDrawer = () => setDrawerOpen(false)

  return (
    <div className="flex min-h-screen">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r bg-sidebar lg:flex">
        <div className="flex h-14 items-center border-b px-4">
          <Link href="/dashboard" className="text-sm font-semibold tracking-tight">
            {tCommon('app_name')}
          </Link>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          <NavLinks allowedKeys={allowedKeys} />
        </div>
        <div className="border-t p-3">
          <UserMenu user={user} locale={locale} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="sticky top-0 z-40 flex h-14 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/75">
          {/* Mobile drawer trigger — visible below lg only */}
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetTrigger
              render={
                <button
                  type="button"
                  aria-label={t('menu_open')}
                  className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
                />
              }
            >
              <MenuIcon className="size-5" aria-hidden="true" />
            </SheetTrigger>
            <SheetContent side="left" className="w-72 gap-0 p-0">
              <SheetHeader className="border-b">
                <SheetTitle>{tCommon('app_name')}</SheetTitle>
              </SheetHeader>
              <div className="flex-1 overflow-y-auto p-3">
                <NavLinks allowedKeys={allowedKeys} onNavigate={closeDrawer} />
              </div>
              <div className="border-t p-3">
                <UserMenu user={user} locale={locale} onAction={closeDrawer} />
              </div>
            </SheetContent>
          </Sheet>

          <span className="text-sm font-semibold tracking-tight lg:hidden">
            {tCommon('app_name')}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <ThemeSwitcher />
            <LocaleSwitcher />
            <div className="hidden lg:block">
              <UserMenu user={user} locale={locale} iconOnly />
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6">{children}</main>
      </div>
    </div>
  )
}
