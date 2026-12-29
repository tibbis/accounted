import { describe, expect, it } from 'vitest'
import { getPool } from './setup'

// pg-real coverage for 20261230120000_enable_banking_payment_provider.sql:
// payment orders and signing batches accept enable_banking, and the signing
// claim no longer refuses that provider as unknown.

describe('enable banking payment provider', () => {
  it('lets payment_orders and payment_order_batches store enable_banking', async () => {
    const pool = getPool()
    const orders = await pool.query(
      `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = 'public.payment_orders'::regclass
          AND pg_get_constraintdef(oid) LIKE '%enable_banking%'`,
    )
    const batches = await pool.query(
      `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = 'public.payment_order_batches'::regclass
          AND pg_get_constraintdef(oid) LIKE '%enable_banking%'`,
    )
    expect(orders.rows[0]?.def).toContain('enable_banking')
    expect(batches.rows[0]?.def).toContain('enable_banking')
  })

  it('lets the signing claim name enable_banking', async () => {
    const pool = getPool()
    const fn = await pool.query(
      `SELECT pg_get_functiondef('public.claim_payment_orders_for_signing(uuid, uuid[], text, uuid)'::regprocedure) AS def`,
    )
    expect(fn.rows[0]?.def).toContain('enable_banking')
    expect(fn.rows[0]?.def).not.toMatch(/p_provider IS DISTINCT FROM 'open_payments'/)
  })
})
