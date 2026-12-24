const EMAIL_KEY = /email/i
const MASKED_EMAIL = /^[^@\s]*\*{3}@/

export function maskEmail(value: string): string {
  if (MASKED_EMAIL.test(value)) return value // idempotent
  const at = value.indexOf('@')
  if (at < 0) return '***'
  const local = value.slice(0, at)
  const domain = value.slice(at) // keeps '@'
  const head = local.slice(0, 1)
  return `${head}***${domain}`
}

/** Recursive walk over parsed JSON values (audit_logs json columns arrive as objects). */
export function maskSensitiveData(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => maskSensitiveData(item))
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] =
        EMAIL_KEY.test(key) && typeof item === 'string' ? maskEmail(item) : maskSensitiveData(item)
    }
    return out
  }
  return value
}
