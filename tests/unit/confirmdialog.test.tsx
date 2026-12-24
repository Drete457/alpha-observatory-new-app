import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NextIntlClientProvider } from 'next-intl'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import messages from '../../messages/en.json'

function renderDialog(props: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        entityName="John Doe"
        onConfirm={vi.fn()}
        {...props}
      />
    </NextIntlClientProvider>
  )
}

describe('ConfirmDialog', () => {
  it('names the entity in the confirmation copy', () => {
    renderDialog()
    expect(screen.getByText('Are you sure you want to delete John Doe?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('invokes onConfirm on the destructive button', async () => {
    const onConfirm = vi.fn()
    renderDialog({ onConfirm })
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
