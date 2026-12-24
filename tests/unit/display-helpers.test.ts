import { describe, expect, it } from 'vitest'
import { dtoToFormValues, formatDate } from '@/features/users/lib/display'
import { dtoToActivityFormValues, endOfDayIso } from '@/features/activities/lib/display'
import {
  dtoToDetailRows,
  formatEntryDateTime,
  nowDateTimeLocalValue,
} from '@/features/reception/lib/display'
import type { UserDTO } from '@/types/user'
import type { ActivityDTO } from '@/types/activity'
import type { ReceptionEntryDTO } from '@/types/reception'

const userDto: UserDTO = {
  id: 'u1',
  full_name: 'João Silva',
  email: 'joao@example.test',
  image: null,
  followed_by: { id: 'u2', full_name: 'Ana Follow' },
  country: { id: 'c1', name: 'Portugal', code: 'PT' },
  local_hour: '09:00',
  media_contacted: [
    { id: 'm1', media_type: 'email' },
    { id: 'm2', media_type: 'whatsapp' },
  ],
  social: [
    { id: 's1', platform: 'Telegram', handle: '@joao' },
    { id: 's2', platform: 'WhatsApp', handle: '+351900000000' },
  ],
  first_activity_date: '2024-05-17T00:00:00.000Z',
  contacted_by: null,
  gender: 'female',
  group_age: '26-35',
  occupation: null,
  contact_type: 'volunteer',
  role: { id: 'r1', name: 'Editor' },
  status: 'active',
  created_at: '2024-01-01T00:00:00.000Z',
  updated_at: '2024-01-02T00:00:00.000Z',
}

const activityDto: ActivityDTO = {
  id: 'a1',
  activity_type: { id: 't2', name: 'Community Meeting (Alpha Cafe)' },
  activity_date: '2025-03-10T00:00:00.000Z',
  title: 'Town Hall Outreach',
  notes: null,
  created_at: '2025-01-01T00:00:00.000Z',
  updated_at: '2025-01-01T00:00:00.000Z',
  participants_count: 3,
}

const receptionDto: ReceptionEntryDTO = {
  id: 'e1',
  entry_date: '2025-06-01T15:42:00.000Z',
  user: { id: 'u1', full_name: 'João Silva' },
  visitor_name: null,
  purpose: 'Welcome desk',
  notes: '',
  created_by: { id: 'u2', full_name: 'Ana Follow' },
  created_at: '2025-06-01T15:45:00.000Z',
}

describe('users/lib/display', () => {
  it('dtoToFormValues maps relations/enums to the string-shaped form defaults', () => {
    const values = dtoToFormValues(userDto)
    expect(values.full_name).toBe('João Silva')
    expect(values.role_id).toBe('r1')
    expect(values.country_id).toBe('c1')
    expect(values.followed_by_id).toBe('u2')
    expect(values.contacted_by_id).toBe('') // null relation → ''
    expect(values.media_contacted).toBe('email, whatsapp')
    expect(values.first_activity_date).toBe('2024-05-17') // <input type=date> shape
    expect(values.occupation).toBe('') // null → ''
    expect(values.group_age).toBe('26-35')
    expect(values.social).toEqual([
      { platform: 'Telegram', handle: '@joao' },
      { platform: 'WhatsApp', handle: '+351900000000' },
    ])
  })

  it('formatDate localizes valid ISO dates and degrades on junk', () => {
    expect(formatDate('2024-05-17T00:00:00.000Z', 'en')).toMatch(/May\s+17,\s*2024/)
    expect(formatDate('2024-05-17T00:00:00.000Z', 'it')).toMatch(/17/)
    expect(formatDate(null, 'en')).toBe('')
    expect(formatDate(undefined, 'en')).toBe('')
    expect(formatDate('not-a-date', 'en')).toBe('')
  })
})

describe('activities/lib/display', () => {
  it('dtoToActivityFormValues produces date-shaped + passthrough fields', () => {
    const values = dtoToActivityFormValues(activityDto)
    expect(values.activity_type_id).toBe('t2')
    expect(values.activity_date).toBe('2025-03-10')
    expect(values.title).toBe('Town Hall Outreach')
    expect(values.notes).toBe('')
  })

  it('endOfDayIso extends a day-picked filter to the inclusive upper bound', () => {
    expect(endOfDayIso('2025-03-10')).toBe('2025-03-10T23:59:59.999Z')
    // leap-day + year boundary arithmetic
    expect(endOfDayIso('2024-02-29')).toBe('2024-02-29T23:59:59.999Z')
    expect(endOfDayIso('2024-12-31')).toBe('2024-12-31T23:59:59.999Z')
    // non-day shapes are "not applied"
    expect(endOfDayIso('2025-03-10T12:00')).toBeUndefined()
    expect(endOfDayIso('garbage')).toBeUndefined()
    expect(endOfDayIso('2025-13-40')).toBeUndefined()
  })
})

describe('lib/utils (Phase 12 coverage)', () => {
  it('cn merges conditional classes (tailwind-merge dedupe)', async () => {
    const { cn } = await import('@/lib/utils')
    expect(cn('p-2', false && 'hidden', 'p-4')).toBe('p-4')
    expect(cn('text-sm', 'text-sm')).toBe('text-sm')
  })

  it('generateId yields RFC-4122 v4 uuids', async () => {
    const { generateId } = await import('@/lib/utils')
    expect(generateId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
  })
})

describe('reception/lib/display', () => {
  it('nowDateTimeLocalValue returns the datetime-local prefix (UTC wall time)', () => {
    const value = nowDateTimeLocalValue()
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  })

  it('formatEntryDateTime localizes and passes junk through untouched', () => {
    expect(formatEntryDateTime('2025-06-01T15:42:00.000Z', 'en')).toMatch(/Jun/)
    expect(formatEntryDateTime('nope', 'en')).toBe('nope')
  })

  it('dtoToDetailRows renders every row, nulls normalized to em dash', () => {
    const rows = dtoToDetailRows(receptionDto, 'en')
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]))
    expect(rows).toHaveLength(5)
    expect(byKey.visitor_name).toBe('—')
    expect(byKey.purpose).toBe('Welcome desk')
    expect(byKey.notes).toBe('—') // empty string also normalizes
    expect(byKey.entry_date).toMatch(/Jun/)
    expect(byKey.created_at).toMatch(/Jun/)
  })
})
