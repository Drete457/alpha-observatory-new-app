import { signOutAction } from '@/server/auth/auth-actions'

export function SignOutButton({
  locale,
  className,
}: Readonly<{ locale: string; className?: string }>) {
  return (
    <form action={signOutAction}>
      <input type="hidden" name="locale" value={locale} />
      <button
        type="submit"
        className={
          className ??
          'inline-flex w-full items-center justify-center rounded-md border px-3 py-1.5 text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        }
      >
        Sign out
      </button>
    </form>
  )
}
