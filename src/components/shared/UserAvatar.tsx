/**
 * Read-only user avatar (table rows, detail header). Display-only — the editable
 * counterpart is AvatarEditor. Stored uploads map to the authenticated
 * /api/avatars route via avatarDisplaySrc; OAuth URLs pass through (CSP img-src
 * allows googleusercontent). No photo → initials fallback (UserMenu pattern).
 *
 * Server-component compatible (no hooks/state) so pages can render it directly.
 */
import { avatarDisplaySrc } from '@/features/profile/lib/avatar-policy'
import { cn } from '@/lib/utils'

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

export interface UserAvatarProps {
  /** users.image as stored (OAuth URL or /uploads/avatars/… path); null = none. */
  image: string | null | undefined
  name: string
  /** Tailwind size classes — default is the small table size. */
  className?: string
}

export function UserAvatar({ image, name, className }: UserAvatarProps) {
  const src = avatarDisplaySrc(image)
  const size = cn('size-8 shrink-0 rounded-full', className)
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- stored 32px avatar or external OAuth URL; next/image cannot optimize either meaningfully at this size
      <img src={src} alt="" referrerPolicy="no-referrer" className={cn(size, 'object-cover')} />
    )
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        size,
        'flex items-center justify-center bg-muted text-xs font-medium text-muted-foreground'
      )}
    >
      {initials(name)}
    </span>
  )
}
