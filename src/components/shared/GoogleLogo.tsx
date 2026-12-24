/**
 * Google brand mark for the sign-in button (lucide has no brand icons). Decorative —
 * the button text carries the accessible name (aria-hidden).
 */
export function GoogleLogo() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        fill="#4285F4"
        d="M23.52 12.27c0-.85-.08-1.67-.23-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.96-1.08 7.94-2.91l-3.88-3.01c-1.07.72-2.45 1.15-4.06 1.15a7.35 7.35 0 0 1-6.92-5.05H1.06v3.1A11.99 11.99 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.08 14.18a7.37 7.37 0 0 1 0-4.36v-3.1H1.06a11.99 11.99 0 0 0 0 10.56l4.02-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.77 0 3.35.61 4.6 1.8l3.42-3.42A11.55 11.55 0 0 0 12 0 11.99 11.99 0 0 0 1.06 6.71l4.02 3.11A7.33 7.33 0 0 1 12 4.77Z"
      />
    </svg>
  )
}
