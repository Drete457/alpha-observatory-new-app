import { describe, expect, it } from 'vitest'
import {
  buildPaginatedResponse,
  clampLimit,
  decodeCursor,
  encodeCursor,
  resolvePagination,
} from '@/lib/pagination'

const idA = '11111111-1111-4111-8111-111111111111'
const idB = '22222222-2222-4222-8222-222222222222'

describe('clampLimit', () => {
  it('defaults to 20 and clamps to [1, 100]', () => {
    expect(clampLimit(undefined)).toBe(20)
    expect(clampLimit(NaN)).toBe(20)
    expect(clampLimit(0)).toBe(1)
    expect(clampLimit(-5)).toBe(1)
    expect(clampLimit(50)).toBe(50)
    expect(clampLimit(500)).toBe(100)
    expect(clampLimit(20.9)).toBe(20)
  })
})

describe('cursor encode/decode', () => {
  it('round-trips a UUID cursor', () => {
    expect(decodeCursor(encodeCursor(idA))).toBe(idA)
  })

  it('rejects malformed, tampered and SQL-shaped cursors (→ first page)', () => {
    expect(decodeCursor(undefined)).toBeNull()
    expect(decodeCursor('')).toBeNull()
    expect(decodeCursor('garbage!!!')).toBeNull()
    // base64 of non-UUID text
    expect(decodeCursor(Buffer.from('anything').toString('base64url'))).toBeNull()
    // injected predicate attempt
    expect(decodeCursor(Buffer.from("1' OR '1'='1").toString('base64url'))).toBeNull()
  })
})

describe('resolvePagination', () => {
  it('normalizes params for repository queries', () => {
    expect(resolvePagination({})).toEqual({ limit: 20, cursor: null })
    expect(resolvePagination({ limit: 7, cursor: encodeCursor(idB) })).toEqual({
      limit: 7,
      cursor: idB,
    })
    expect(resolvePagination({ limit: 9999, cursor: 'nope' })).toEqual({
      limit: 100,
      cursor: null,
    })
  })
})

describe('buildPaginatedResponse (limit+1 probe)', () => {
  it('hasNextPage false when probe row absent; nextCursor null', () => {
    const rows = [{ id: idA }, { id: idB }]
    const result = buildPaginatedResponse(rows, { limit: 2, cursor: null })
    expect(result.data).toEqual(rows)
    expect(result.hasNextPage).toBe(false)
    expect(result.nextCursor).toBeNull()
    expect(result.hasPreviousPage).toBe(false)
    expect(result.previousCursor).toBeNull()
  })

  it('trims the probe row and emits the LAST returned id as nextCursor', () => {
    const rows = [{ id: idA }, { id: idB }, { id: idA }]
    const result = buildPaginatedResponse(rows, { limit: 2, cursor: null })
    expect(result.data).toHaveLength(2)
    expect(result.hasNextPage).toBe(true)
    expect(decodeCursor(result.nextCursor!)).toBe(idB)
  })

  it('previousCursor echoes the request cursor when paginating', () => {
    const result = buildPaginatedResponse([{ id: idA }], { limit: 20, cursor: idA })
    expect(result.hasPreviousPage).toBe(true)
    expect(decodeCursor(result.previousCursor!)).toBe(idA)
  })
})
