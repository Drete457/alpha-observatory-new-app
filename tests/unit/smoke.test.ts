import { describe, expect, it } from 'vitest'

describe('vitest smoke', () => {
  it('boots the node test environment and evaluates assertions', () => {
    expect(typeof window).toBe('undefined')
    expect(1 + 1).toBe(2)
  })

  it('resolves the @ alias to src/', async () => {
    const utils = await import('@/lib/utils')
    expect(typeof utils.cn).toBe('function')
  })
})
