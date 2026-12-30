/**
 * Prefill for paying the owner back what 2893 (or the legal form's owner
 * settlement account) still owes: the posted credit balance, to the private
 * account saved on company settings.
 */

import { isEntityType, ownerSettlementAccount, resolveCompanyEntityType } from '@/lib/company/entity-type'
import { roundOre, sumOre } from '@/lib/money'
import { fetchEntryLines } from '@/lib/bookkeeping/entry-lines'
import type { OperationContext, OperationOutcome } from '@/lib/operations/types'
import { writeCompanySettings } from '@/lib/company/settings-writer'

export interface OwnerReimbursementPrefill {
  counter_account: string
  amount: number
  payee_name: string | null
  clearing: string | null
  account: string | null
  message: string
}

interface BalanceLine {
  debit_amount: number | string | null
  credit_amount: number | string | null
}

export function ownerSettlementBalance(lines: readonly BalanceLine[]): number {
  return roundOre(sumOre(lines.map((line) => Number(line.credit_amount ?? 0) - Number(line.debit_amount ?? 0))))
}

export async function readOwnerReimbursementPrefill(
  ctx: Pick<OperationContext, 'supabase' | 'companyId'>,
): Promise<OperationOutcome<OwnerReimbursementPrefill>> {
  const { data: settings, error: settingsError } = await ctx.supabase
    .from('company_settings')
    .select('entity_type, company_name, owner_payout_name, owner_payout_clearing, owner_payout_account')
    .eq('company_id', ctx.companyId)
    .maybeSingle()
  if (settingsError) return { ok: false, code: 'INTERNAL_ERROR' }
  if (!settings) return { ok: false, code: 'NOT_FOUND' }

  const entityType = isEntityType(settings.entity_type)
    ? settings.entity_type
    : await resolveCompanyEntityType(ctx.supabase, ctx.companyId)
  const counter = ownerSettlementAccount(entityType, 'contribution')

  const lines = await fetchEntryLines<BalanceLine>({
    supabase: ctx.supabase,
    lineColumns: 'debit_amount, credit_amount',
    filterEntries: (query) => query.eq('company_id', ctx.companyId).eq('status', 'posted'),
    filterLines: (query) => query.eq('account_number', counter),
  })

  return {
    ok: true,
    data: {
      counter_account: counter,
      amount: Math.max(0, ownerSettlementBalance(lines)),
      payee_name: settings.owner_payout_name?.trim() || settings.company_name || null,
      clearing: settings.owner_payout_clearing?.trim() || null,
      account: settings.owner_payout_account?.trim() || null,
      message: 'Utlägg',
    },
  }
}

export async function saveOwnerPayoutAccount(
  ctx: OperationContext,
  input: { name: string; clearing: string; account: string },
): Promise<OperationOutcome<{ saved: true }>> {
  const name = input.name.trim()
  const clearing = input.clearing.replace(/\D/g, '')
  const account = input.account.replace(/\D/g, '')
  if (!name || clearing.length < 4 || account.length < 2) {
    return { ok: false, code: 'VALIDATION_ERROR' }
  }
  const written = await writeCompanySettings(ctx, {
    owner_payout_name: name,
    owner_payout_clearing: clearing,
    owner_payout_account: account,
  })
  if (!written.ok) return written
  return { ok: true, data: { saved: true } }
}
