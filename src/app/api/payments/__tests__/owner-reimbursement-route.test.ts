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
const saveAccount = vi.hoisted(() => vi.fn())
vi.mock('@/lib/payments/orders/owner-reimbursement', () => ({
  readOwnerReimbursementPrefill: readPrefill,
  saveOwnerPayoutAccount: saveAccount,
}))

import { GET, PUT } from '../owner-reimbursement/route'

const none = { params: Promise.resolve({}) }
const get = () => createMockRequest('/api/payments/owner-reimbursement')
const put = (body: unknown) => createMockRequest('/api/payments/owner-reimbursement', { method: 'PUT', body })

const PREFILL = {
  counter_account: '2893',
  amount: 1240,
  payee_name: 'Anna Andersson',
  clearing: '5000',
  account: '1234567',
  message: 'Utlägg',
}

const SAVE = { name: 'Anna Andersson', clearing: '5000', account: '1234567' }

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

describe('PUT /api/payments/owner-reimbursement', () => {
  it('answers 401 without a session', async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } })
    const response = await PUT(put(SAVE), none)
    expect(response.status).toBe(401)
    expect(saveAccount).not.toHaveBeenCalled()
  })

  it('answers 400 for a missing name, a short clearing or a short account', async () => {
    for (const body of [
      { ...SAVE, name: ' ' },
      { ...SAVE, clearing: '12' },
      { ...SAVE, account: '1' },
    ]) {
      const response = await PUT(put(body), none)
      expect(response.status).toBe(400)
    }
    expect(saveAccount).not.toHaveBeenCalled()
  })

  it('saves the owner payout account', async () => {
    saveAccount.mockResolvedValue({ ok: true, data: { saved: true } })
    const { status, body } = await parseJsonResponse<{ data: { saved: true } }>(await PUT(put(SAVE), none))
    expect(status).toBe(200)
    expect(body.data).toEqual({ saved: true })
    expect(saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
      SAVE,
    )
  })
})
