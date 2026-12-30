import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockRequest, createQueuedMockSupabase, parseJsonResponse } from '@/tests/helpers'

const { supabase: mockSupabase, reset } = createQueuedMockSupabase()

vi.mock('@/lib/supabase/server', () => ({
  createClient: () => Promise.resolve(mockSupabase),
  createServiceClient: () => mockSupabase,
}))
vi.mock('@/lib/company/context', () => ({
  requireCompanyId: vi.fn().mockResolvedValue('company-1'),
  getActiveCompanyId: vi.fn().mockResolvedValue('company-1'),
}))
vi.mock('@/lib/auth/require-write', () => ({
  requireWritePermission: vi.fn().mockResolvedValue({ ok: true }),
}))

const readPrefill = vi.hoisted(() => vi.fn())
const createFile = vi.hoisted(() => vi.fn())
vi.mock('@/lib/payments/orders/owner-reimbursement', () => ({
  readOwnerReimbursementPrefill: readPrefill,
  createOwnerReimbursementFile: createFile,
}))

import { GET, POST } from '../owner-reimbursement/route'

const none = { params: Promise.resolve({}) }
const get = () => createMockRequest('/api/payments/owner-reimbursement')
const post = (body: unknown) => createMockRequest('/api/payments/owner-reimbursement', { method: 'POST', body })

const PREFILL = {
  counter_account: '2893',
  amount: 1240,
  payee_name: 'Anna Andersson',
  clearing: '5000',
  account: '1234567',
  message: 'Utlägg',
}

const PAYOUT = { name: 'Anna Andersson', clearing: '5000', account: '1234567' }

type ErrorBody = { error: { code: string; message: string } }

beforeEach(() => {
  vi.clearAllMocks()
  reset()
  mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: 'user-1', email: 'test@test.se' } } })
})

describe('GET /api/payments/owner-reimbursement', () => {
  it('answers 401 without a session', async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } })
    const response = await GET(get(), none)
    expect(response.status).toBe(401)
    expect(readPrefill).not.toHaveBeenCalled()
  })

  it('answers the 2893 prefill', async () => {
    readPrefill.mockResolvedValue({ ok: true, data: PREFILL })
    const { status, body } = await parseJsonResponse<{ data: typeof PREFILL }>(await GET(get(), none))
    expect(status).toBe(200)
    expect(body.data).toEqual(PREFILL)
    expect(readPrefill).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-1' }))
  })

  it('answers 404 when the company settings row is missing', async () => {
    readPrefill.mockResolvedValue({ ok: false, code: 'NOT_FOUND' })
    const { status, body } = await parseJsonResponse<ErrorBody>(await GET(get(), none))
    expect(status).toBe(404)
    expect(body.error.code).toBe('NOT_FOUND')
  })
})

describe('POST /api/payments/owner-reimbursement', () => {
  it('answers 401 without a session', async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } })
    const response = await POST(post(PAYOUT), none)
    expect(response.status).toBe(401)
    expect(createFile).not.toHaveBeenCalled()
  })

  it('answers 400 for a missing name, a short clearing or a short account', async () => {
    for (const body of [
      { ...PAYOUT, name: ' ' },
      { ...PAYOUT, clearing: '12' },
      { ...PAYOUT, account: '1' },
    ]) {
      const response = await POST(post(body), none)
      expect(response.status).toBe(400)
    }
    expect(createFile).not.toHaveBeenCalled()
  })

  it('answers 404 when the company settings row is missing', async () => {
    createFile.mockResolvedValue({ ok: false, code: 'NOT_FOUND' })
    expect((await POST(post(PAYOUT), none)).status).toBe(404)
  })

  it('answers the payment file as a download', async () => {
    createFile.mockResolvedValue({ ok: true, data: { xml: '<Document/>', filename: 'pain001_utlagg_2026-12-30.xml' } })
    const response = await POST(post(PAYOUT), none)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('application/xml')
    expect(response.headers.get('Content-Disposition')).toContain('pain001_utlagg_2026-12-30.xml')
    expect(await response.text()).toBe('<Document/>')
    expect(createFile).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
      PAYOUT,
    )
  })
})
