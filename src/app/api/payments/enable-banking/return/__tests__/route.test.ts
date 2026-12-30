import { beforeEach, describe, expect, it, vi } from 'vitest'

const maybeSingle = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle }),
      }),
    }),
  })),
}))

import { GET } from '../route'

describe('GET /api/payments/enable-banking/return', () => {
  beforeEach(() => {
    maybeSingle.mockReset()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://accounting.helle.cc')
  })

  it('sends a successful bank return back to Betalningar with the signing named', async () => {
    maybeSingle.mockResolvedValue({ data: { batch_id: 'batch-1', end_to_end_id: 'ACC123' }, error: null })
    const response = await GET(new Request('https://accounting.helle.cc/api/payments/enable-banking/return?state=ACC123'))
    expect(response.status).toBe(307)
    const location = new URL(response.headers.get('location')!)
    expect(location.pathname).toBe('/payments')
    expect(location.searchParams.get('signing')).toBe('batch-1')
    expect(location.searchParams.get('result')).toBe('ok')
  })

  it('marks a cancelled BankID as an error return', async () => {
    maybeSingle.mockResolvedValue({ data: { batch_id: 'batch-1', end_to_end_id: 'ACC123' }, error: null })
    const response = await GET(new Request('https://accounting.helle.cc/api/payments/enable-banking/return?state=ACC123&error=access_denied'))
    const location = new URL(response.headers.get('location')!)
    expect(location.searchParams.get('result')).toBe('error')
    expect(location.searchParams.get('code')).toBe('ACCESS_DENIED')
  })
})
