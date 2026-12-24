'use client'

/**
 * User menu for the AppShell (topbar + drawer). Avatar comes from the OAuth profile
 * (googleusercontent allowed by CSP img-src); fallback = initials. Sign-out calls the
 * server action directly (redirects to /{locale}/login, logout audit via events.signOut).
 */
import * as React from 'react'
import { useTranslations } from 'next-intl'
import { signOutAction } from '@/server/auth/auth-actions'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LogOutIcon } from 'lucide-react'
import { avatarDisplaySrc } from '@/features/profile/lib/avatar-policy'
import type { ShellUser } from './AppShell'

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?'
  )
}

export function UserMenu({
  user,
  locale,
  iconOnly = false,
  onAction,
}: Readonly<{
  user: ShellUser
  locale: string
  iconOnly?: boolean
  onAction?: () => void
}>) {
  const t = useTranslations('nav')
  const formData = new FormData()
  formData.set('locale', locale)

  const handleSignOut = () => {
    onAction?.()
    void signOutAction(formData)
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('user_menu')}
        className="inline-flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[open]:bg-muted"
      >
        {avatarDisplaySrc(user.image) ? (
          // eslint-disable-next-line @next/next/no-img-element -- external OAuth avatar; next/image would need remotePatterns for a mutable third-party host
          <img
            src={avatarDisplaySrc(user.image)!}
            alt=""
            referrerPolicy="no-referrer"
            className="size-8 shrink-0 rounded-full object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium"
          >
            {initials(user.name)}
          </span>
        )}
        {!iconOnly && (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{user.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {/* Base UI requires GroupLabel inside a Menu.Group — outside it the popup render
            throws "MenuGroupContext is missing" (caught by the app error boundary). */}
        <DropdownMenuGroup>
          <DropdownMenuLabel className="truncate">{user.email}</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={handleSignOut}>
          <LogOutIcon aria-hidden="true" />
          {t('sign_out')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
