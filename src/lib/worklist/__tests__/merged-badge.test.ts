import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../aggregate', () => ({
  getWorklistCounts: vi.fn(),
}))

import { getWorklistCounts } from '../aggregate'
import { getMergedWorklistBadgeTotal } from '../merged-badge'
import type { WorklistCounts } from '../types'

function counts(partial: {
  total: number
  inbox_document?: number
}): WorklistCounts {
  return {
    total: partial.total,
    counts: {
      inbox_document: partial.inbox_document ?? 0,
    } as WorklistCounts['counts'],
  }
}

describe('getMergedWorklistBadgeTotal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sums each membership total, inbox included', async () => {
    vi.mocked(getWorklistCounts)
      .mockResolvedValueOnce(counts({ total: 5, inbox_document: 2 }))
      .mockResolvedValueOnce(counts({ total: 4, inbox_document: 3 }))

    const result = await getMergedWorklistBadgeTotal({} as never, ['a', 'b'])

    expect(result.total).toBe(9)
    expect(result.byCompany).toHaveLength(2)
  })

  it('returns zero for an empty membership list', async () => {
    const result = await getMergedWorklistBadgeTotal({} as never, [])
    expect(result).toEqual({ total: 0, byCompany: [] })
    expect(getWorklistCounts).not.toHaveBeenCalled()
  })
})
