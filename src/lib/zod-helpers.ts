/** Trim + map '' → undefined so `.optional()` chains behave for HTML form inputs. */
export function emptyToUndefined(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

export function emptyToNull(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

export function dateOnlyToIso(value: unknown): unknown {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return `${value}T00:00:00.000Z`
  }
  return value
}

export function csvToArray(value: unknown): unknown {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const cleaned = items.map((item) => String(item).trim()).filter((item) => item.length > 0)
  return cleaned.length > 0 ? cleaned : undefined
}

/** Same as csvToArray but ''/empty list → NULL (explicit clear for the users edit form). */
export function csvToArrayOrNull(value: unknown): unknown {
  if (value === undefined) return undefined
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const cleaned = items.map((item) => String(item).trim()).filter((item) => item.length > 0)
  return cleaned.length > 0 ? cleaned : null
}
