import type { GenericSettingType } from '@/types/settings'

/** Stored (typed) value → the textual form initial value for the given type. */
export function settingValueToText(value: unknown, type: GenericSettingType): string {
  switch (type) {
    case 'string':
      return typeof value === 'string' ? value : String(value ?? '')
    case 'number':
      return value === null || value === undefined ? '' : String(value)
    case 'boolean':
      return value === true ? 'true' : value === false ? 'false' : ''
    case 'json':
      try {
        return JSON.stringify(value, null, 2) ?? ''
      } catch {
        return String(value ?? '')
      }
  }
}

/** Table preview: one line, truncated; JSON compacted (no pretty newlines in rows). */
export function settingValuePreview(value: unknown, type: GenericSettingType): string {
  const text =
    type === 'json'
      ? settingValueToText(value, 'json').replace(/\s+/g, ' ')
      : settingValueToText(value, type)
  return text.length > 60 ? `${text.slice(0, 57)}…` : text || '—'
}
