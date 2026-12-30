import { describe, expect, it } from 'vitest'
import { ownerSettlementBalance } from '../owner-reimbursement'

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
