import type { ReceptionEntryDTO } from '@/types/reception'

export function nowDateTimeLocalValue(): string {
  return new Date().toISOString().slice(0, 16)
}

/** entry_date ISO → localized "Dec 7, 2026, 3:42 PM" (Intl, locale-aware). */
export function formatEntryDateTime(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

/** Detail card rows (label key → display value); nulls normalize to an em dash. */
export function dtoToDetailRows(
  dto: ReceptionEntryDTO,
  locale: string
): Array<{ key: string; value: string }> {
  return [
    { key: 'entry_date', value: formatEntryDateTime(dto.entry_date, locale) },
    { key: 'visitor_name', value: dto.visitor_name || '—' },
    { key: 'purpose', value: dto.purpose || '—' },
    { key: 'notes', value: dto.notes || '—' },
    { key: 'created_at', value: formatEntryDateTime(dto.created_at, locale) },
  ]
}
