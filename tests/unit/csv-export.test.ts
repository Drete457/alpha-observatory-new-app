import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listForExport: vi.fn(),
  listParticipations: vi.fn(),
}))

vi.mock('@/server/repositories/user.repository', () => ({
  userRepository: {
    listForExport: mocks.listForExport,
    listParticipations: mocks.listParticipations,
  },
}))

import { buildUsersCsv, escapeCsv } from '@/server/services/csv-export.service'

function exportUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    full_name: 'Ana Silva',
    email: 'ana@example.com',
    followed_by_name: 'Bruno Costa',
    country_name: 'Portugal',
    local_hour: 'evenings',
    media_contacted: ['email', 'facebook'],
    first_activity_date: new Date('2024-03-09T00:00:00.000Z'),
    contacted_by_name: 'Bruno Costa',
    gender: 'female',
    group_age: '26-35',
    occupation: 'Engineer',
    contact_type: 'volunteer',
    role_name: 'Read',
    status: 'active',
    ...overrides,
  }
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out += decoder.decode(value, { stream: true })
  }
  return out + decoder.decode()
}

describe('escapeCsv', () => {
  it('passes plain values through', () => {
    expect(escapeCsv('Ana Silva')).toBe('Ana Silva')
    expect(escapeCsv(null)).toBe('')
    expect(escapeCsv(undefined)).toBe('')
  })

  it('quotes and doubles inner quotes (RFC 4180)', () => {
    expect(escapeCsv('say "hi"')).toBe('"say ""hi"""')
    expect(escapeCsv('a,b')).toBe('"a,b"')
    expect(escapeCsv('line1\nline2')).toBe('"line1\nline2"')
  })

  it('neutralizes formula injection with a leading apostrophe', () => {
    expect(escapeCsv('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)")
    expect(escapeCsv('+1 555 1234')).toBe("'+1 555 1234")
    expect(escapeCsv('-5deg')).toBe("'-5deg")
    expect(escapeCsv('@admin')).toBe("'@admin")
    expect(escapeCsv('\tx')).toBe("'\tx")
  })

  it('quotes formula values that also need quoting', () => {
    expect(escapeCsv('=a,b')).toBe('"\'=a,b"')
  })
})

describe('buildUsersCsv', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listParticipations.mockResolvedValue([])
  })

  it('renders header + one row per user, CRLF-terminated', async () => {
    mocks.listForExport.mockResolvedValue([exportUser()])
    const { stream, rows } = await buildUsersCsv({})
    expect(rows).toBe(1)
    const csv = await readStream(stream)
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe(
      'Full name,Email,Followed by,Country,Local Hour,Media Contacted,First activity date,' +
        'Contacted by,Gender,Group Age,Occupation,Contact type,Role,Status,Activity type,' +
        'Activity date,Activity title,Attended at,Participation notes'
    )
    expect(lines[1]).toBe(
      'Ana Silva,ana@example.com,Bruno Costa,Portugal,evenings,email;facebook,' +
        '2024-03-09T00:00:00.000Z,Bruno Costa,female,26-35,Engineer,volunteer,Read,active,,,,,'
    )
    expect(lines[lines.length - 1]).toBe('') // trailing CRLF
    // RFC 4180 line endings: every LF is preceded by CR (no lone \n)
    const loneLf = csv.replace(/\r\n/g, '')
    expect(loneLf).not.toContain('\n')
  })

  it('emits one row per participation with the activity columns filled', async () => {
    mocks.listForExport.mockResolvedValue([exportUser()])
    mocks.listParticipations.mockResolvedValue([
      {
        user_id: 'u1',
        activity_type_name: 'Meeting',
        activity_date: new Date('2024-05-01T18:00:00.000Z'),
        activity_title: 'May meetup',
        attended_at: new Date('2024-05-01T18:05:00.000Z'),
        participation_notes: 'on time',
      },
      {
        user_id: 'u1',
        activity_type_name: 'Workshop',
        activity_date: new Date('2024-06-02T09:00:00.000Z'),
        activity_title: 'Intro workshop',
        attended_at: null,
        participation_notes: null,
      },
    ])
    const { stream, rows } = await buildUsersCsv({ status: 'active' }, { from: '2024-04-01' })
    expect(rows).toBe(1) // rows counts USERS, not joined lines
    const csv = await readStream(stream)
    const lines = csv.split('\r\n').filter((l) => l.length > 0)
    expect(lines).toHaveLength(3)
    expect(
      lines[1].endsWith(
        ',Meeting,2024-05-01T18:00:00.000Z,May meetup,2024-05-01T18:05:00.000Z,on time'
      )
    ).toBe(true)
    expect(lines[2].endsWith(',Workshop,2024-06-02T09:00:00.000Z,Intro workshop,,')).toBe(true)
    // filters + window forwarded to the repository (query owned by repository, not here)
    expect(mocks.listForExport).toHaveBeenCalledWith({ status: 'active' })
    expect(mocks.listParticipations).toHaveBeenCalledWith(
      { status: 'active' },
      { from: '2024-04-01' }
    )
  })

  it('escapes user-supplied content (quotes + formulas)', async () => {
    mocks.listForExport.mockResolvedValue([
      exportUser({ full_name: 'Eve "Hacker" Adams', occupation: '=HYPERLINK("http://evil")' }),
    ])
    const csv = await readStream((await buildUsersCsv({})).stream)
    expect(csv).toContain('"Eve ""Hacker"" Adams"')
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"')
  })

  it('handles null optionals without crashing', async () => {
    mocks.listForExport.mockResolvedValue([
      exportUser({
        followed_by_name: null,
        country_name: null,
        local_hour: null,
        media_contacted: null,
        first_activity_date: null,
        contacted_by_name: null,
        gender: null,
        group_age: null,
        occupation: null,
        contact_type: null,
      }),
    ])
    const csv = await readStream((await buildUsersCsv({})).stream)
    const lines = csv.split('\r\n')
    expect(lines[1]).toBe('Ana Silva,ana@example.com,,,,,,,,,,,Read,active,,,,,')
  })

  it('returns headers only for an empty directory', async () => {
    mocks.listForExport.mockResolvedValue([])
    const { stream, rows } = await buildUsersCsv({})
    expect(rows).toBe(0)
    const csv = await readStream(stream)
    expect(csv.split('\r\n')).toHaveLength(2) // header + trailing empty from CRLF
  })
})
