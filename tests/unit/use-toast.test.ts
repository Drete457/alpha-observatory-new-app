import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}))

vi.mock('sonner', () => ({
  toast: { success: mocks.success, error: mocks.error },
}))

import { toast } from '@/components/ui/use-toast'

describe('toast facade (decisions.md §UI Error Display)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('success toasts auto-dismiss after exactly 3000ms', () => {
    toast({ title: 'Saved', description: 'User created' })
    expect(mocks.success).toHaveBeenCalledWith('Saved', {
      description: 'User created',
      duration: 3000,
    })
    expect(mocks.error).not.toHaveBeenCalled()
  })

  it('destructive toasts are sticky (duration Infinity = manual dismiss)', () => {
    toast({ title: 'Error', description: 'Failed', variant: 'destructive' })
    expect(mocks.error).toHaveBeenCalledWith('Error', {
      description: 'Failed',
      duration: Infinity,
    })
    expect(mocks.success).not.toHaveBeenCalled()
  })
})
