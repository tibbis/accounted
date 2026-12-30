import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OperationContext } from '@/lib/operations/types'

const settings = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  write: vi.fn(),
  lines: vi.fn(),
  debtor: vi.fn(),
}))
vi.mock('@/lib/bookkeeping/entry-lines', () => ({ fetchEntryLines: settings.lines }))
vi.mock('@/lib/company/settings-writer', () => ({ writeCompanySettings: settings.write }))
vi.mock('@/lib/payments/batch-service', async (original) => ({
  ...(await original<typeof import('@/lib/payments/batch-service')>()),
  resolveBatchDebtor: settings.debtor,
}))
vi.mock('@/lib/dates/iso', async (original) => ({
  ...(await original<typeof import('@/lib/dates/iso')>()),
  todayIsoStockholm: () => '2026-12-30',
}))

import { createOwnerReimbursementFile, ownerSettlementBalance } from '../owner-reimbursement'

const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: settings.row, error: null }) }
const ctx = { supabase: { from: () => query }, companyId: 'co-1', userId: 'user-1' } as unknown as OperationContext
const PAYOUT = { name: 'Anna Andersson', clearing: '5000', account: '123 45 67' }
const DEBTOR = {
  name: 'Testbolaget AB',
  org_number: '5566778899',
  iban: 'SE4550000000058398257466',
  bic: 'ESSESESS',
  bankgiro: null,
  city: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  settings.row = { entity_type: 'aktiebolag', owner_payout_name: null, owner_payout_clearing: null, owner_payout_account: null }
  settings.lines.mockResolvedValue([{ debit_amount: 0, credit_amount: 1699 }])
  settings.debtor.mockResolvedValue({ ok: true, debtor: DEBTOR })
  settings.write.mockResolvedValue({ ok: true })
})

describe('ownerSettlementBalance', () => {
  it('is the credit balance owed on the owner settlement account', () => {
    expect(ownerSettlementBalance([
      { debit_amount: 0, credit_amount: 1240 },
      { debit_amount: 240, credit_amount: 0 },
    ])).toBe(1000)
  })

  it('is zero when nothing is owed', () => {
    expect(ownerSettlementBalance([])).toBe(0)
  })
})

describe('createOwnerReimbursementFile', () => {
  it('pays the whole balance to the private account and remembers the account', async () => {
    const outcome = await createOwnerReimbursementFile(ctx, PAYOUT)
    if (!outcome.ok || outcome.dryRun) throw new Error('expected a file')
    expect(outcome.data.filename).toBe('pain001_utlagg_2026-12-30.xml')
    expect(outcome.data.xml).toContain('<MsgId>UTL-261230-169900-5566778899</MsgId>')
    expect(outcome.data.xml).toContain('<CtrlSum>1699.00</CtrlSum>')
    expect(outcome.data.xml).toContain('<Ustrd>Utlägg</Ustrd>')
    expect(outcome.data.xml).toContain('Anna Andersson')
    expect(outcome.data.xml).toContain('1234567')
    expect(settings.write).toHaveBeenCalledWith(ctx, {
      owner_payout_name: 'Anna Andersson',
      owner_payout_clearing: '5000',
      owner_payout_account: '1234567',
    })
  })

  it('counts a reversed entry together with its storno', async () => {
    await createOwnerReimbursementFile(ctx, PAYOUT)
    const entries = { eq: vi.fn(), in: vi.fn() }
    entries.eq.mockReturnValue(entries)
    settings.lines.mock.calls[0][0].filterEntries(entries)
    expect(entries.in).toHaveBeenCalledWith('status', ['posted', 'reversed'])
  })

  it('refuses when nothing is owed, the paying account is incomplete or the payee account is wrong', async () => {
    settings.lines.mockResolvedValueOnce([])
    expect(await createOwnerReimbursementFile(ctx, PAYOUT)).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' })
    settings.debtor.mockResolvedValueOnce({ ok: false, missing: 'org_number' })
    expect(await createOwnerReimbursementFile(ctx, PAYOUT)).toMatchObject({ ok: false, code: 'SI_BATCH_DEBTOR_INCOMPLETE' })
    expect(await createOwnerReimbursementFile(ctx, { ...PAYOUT, account: '12' })).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' })
    settings.row = null
    expect(await createOwnerReimbursementFile(ctx, PAYOUT)).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(settings.write).not.toHaveBeenCalled()
  })
})
