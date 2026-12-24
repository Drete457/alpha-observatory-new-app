import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { DataTable, createTableColumnHelper } from '@/components/shared/DataTable'
import messages from '../../messages/en.json'

interface Row {
  id: string
  name: string
}

const helper = createTableColumnHelper<Row>()
const columns = [
  helper.accessor('id', { header: 'ID' }),
  helper.accessor('name', { header: 'Name' }),
]

function renderTable(
  props: {
    data?: Row[]
    hasNextPage?: boolean
    hasPreviousPage?: boolean
    onNextPage?: () => void
    onPreviousPage?: () => void
    pageNumber?: number
  } = {}
) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <DataTable columns={columns} data={[]} ariaLabel="Test table" {...props} />
    </NextIntlClientProvider>
  )
}

describe('DataTable', () => {
  it('renders header cells with semantic thead/th', () => {
    renderTable({ data: [{ id: 'a', name: 'Alpha' }] })
    const table = screen.getByRole('table')
    expect(table.querySelector('thead th:nth-of-type(2)')).toHaveTextContent('Name')
    expect(table.querySelector('tbody')).toHaveTextContent('Alpha')
  })

  it('shows the localized empty state when there are no rows (decisions.md §Empty States)', () => {
    renderTable()
    expect(screen.getByText('No data')).toBeInTheDocument()
  })

  it('exposes the scroll region with an accessible name (responsive-table guidance)', () => {
    renderTable()
    expect(screen.getByRole('region', { name: 'Test table' })).toBeInTheDocument()
  })

  it('pagination buttons reflect cursor availability', () => {
    renderTable({
      data: [{ id: 'a', name: 'Alpha' }],
      hasNextPage: true,
      hasPreviousPage: false,
      onNextPage: vi.fn(),
      onPreviousPage: vi.fn(),
      pageNumber: 1,
    })
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    expect(screen.getByText('Page 1')).toBeInTheDocument()
    expect(screen.queryByText('Last page')).not.toBeInTheDocument()
  })

  it('marks the last page explicitly (cursor pagination has no total count)', () => {
    renderTable({
      data: [{ id: 'a', name: 'Alpha' }],
      hasNextPage: false,
      hasPreviousPage: true,
      onNextPage: vi.fn(),
      onPreviousPage: vi.fn(),
      pageNumber: 4,
    })
    expect(screen.getByText('Page 4')).toBeInTheDocument()
    expect(screen.getByText('Last page')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled()
  })

  it('empty result renders no last-page marker (nothing to page through)', () => {
    renderTable({
      hasNextPage: false,
      onNextPage: vi.fn(),
      onPreviousPage: vi.fn(),
      pageNumber: 1,
    })
    expect(screen.queryByText('Last page')).not.toBeInTheDocument()
  })
})
