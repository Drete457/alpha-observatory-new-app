import {
  CalendarDays,
  ClipboardCheck,
  LayoutDashboard,
  ScrollText,
  Settings,
  Sparkles,
  User as UserIcon,
  Users,
  type LucideIcon,
} from 'lucide-react'

export interface NavItem {
  /** messages/{locale}.json nav.* key suffix. */
  key: string
  /** Locale-less path (createNavigation Link prepends /{locale}). */
  href: string
  permission: string
  icon: LucideIcon
  /** Future phases: hide instead of 404 until the module route exists. */
  available: boolean
}

export const NAV_ITEMS: NavItem[] = [
  {
    key: 'dashboard',
    href: '/dashboard',
    permission: 'profile.self',
    icon: LayoutDashboard,
    available: true,
  },
  { key: 'users', href: '/users', permission: 'users.read', icon: Users, available: true },
  {
    key: 'approvals',
    href: '/approvals',
    permission: 'approvals.review',
    icon: ClipboardCheck,
    available: true,
  },
  {
    key: 'activities',
    href: '/activities',
    permission: 'activities.read',
    icon: CalendarDays,
    available: true,
  },
  {
    key: 'administration',
    href: '/administration',
    permission: 'profile.self',
    icon: Settings,
    available: true,
  },
  { key: 'logs', href: '/logs', permission: 'logs.read', icon: ScrollText, available: true },
  {
    key: 'profile',
    href: '/profile',
    permission: 'profile.self',
    icon: UserIcon,
    available: true,
  },
  // Reception is rarely used — deliberately LAST in the sidebar.
  {
    key: 'reception',
    href: '/reception',
    permission: 'reception.read',
    icon: Sparkles,
    available: true,
  },
]
