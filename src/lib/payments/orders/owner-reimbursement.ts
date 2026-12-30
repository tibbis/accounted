/**
 * Paying the owner back what 2893 (or the legal form's owner settlement
 * account) still owes: the posted credit balance, as a pain.001 file the
 * person uploads to the bank, to the private account saved on company
 * settings. The file books nothing. The bank row that pays it does, against
 * the same account, through the expense payout match.
 */

import { isEntityType, ownerSettlementAccount, resolveCompanyEntityType } from '@/lib/company/entity-type'
import { roundOre, sumOre } from '@/lib/money'
import { fetchEntryLines } from '@/lib/bookkeeping/entry-lines'
import type { OperationContext, OperationOutcome } from '@/lib/operations/types'
import { writeCompanySettings } from '@/lib/company/settings-writer'
import { todayIsoStockholm } from '@/lib/dates/iso'
import { nextBankDayIso } from '@/lib/payments/bank-days'
import { PayeeAccountError } from '@/lib/payments/bank-account'
import { resolveBatchDebtor, supplierPain001Debtor } from '@/lib/payments/batch-service'
import { generateSupplierPain001 } from '@/lib/payments/pain001-supplier'
import { payingAccountMissingSv } from '@/lib/payments/paying-account'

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
    .select('entity_type, owner_payout_name, owner_payout_clearing, owner_payout_account')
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
    filterEntries: (query) => query.eq('company_id', ctx.companyId).in('status', ['posted', 'reversed']),
    filterLines: (query) => query.eq('account_number', counter),
  })

  return {
    ok: true,
    data: {
      counter_account: counter,
      amount: Math.max(0, ownerSettlementBalance(lines)),
      payee_name: settings.owner_payout_name?.trim() || null,
      clearing: settings.owner_payout_clearing?.trim() || null,
      account: settings.owner_payout_account?.trim() || null,
      message: 'Utlägg',
    },
  }
}

/**
 * The payment file for the whole balance, and the account remembered for the
 * next one. The amount is read here, never taken from the browser.
 */
export async function createOwnerReimbursementFile(
  ctx: OperationContext,
  input: { name: string; clearing: string; account: string },
): Promise<OperationOutcome<{ xml: string; filename: string }>> {
  const owed = await readOwnerReimbursementPrefill(ctx)
  if (!owed.ok || owed.dryRun) return owed
  const { amount, counter_account: counter, message } = owed.data
  if (amount <= 0) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      messageSv: `Det finns inget att betala ut: konto ${counter} har ingen skuld till ägaren.`,
      messageEn: `There is nothing to pay out: account ${counter} holds no debt to the owner.`,
    }
  }

  const resolution = await resolveBatchDebtor(ctx.supabase, ctx.companyId)
  if (!resolution.ok) {
    const { missing, account } = resolution
    return {
      ok: false,
      code: 'SI_BATCH_DEBTOR_INCOMPLETE',
      details: { missing },
      ...((missing === 'iban' || missing === 'bic') && account
        ? { messageSv: payingAccountMissingSv(missing, account) }
        : {}),
    }
  }

  const name = input.name.trim()
  const clearing = input.clearing.replace(/\D/g, '')
  const account = input.account.replace(/\D/g, '')
  const today = todayIsoStockholm()
  // The same file made twice in a day keeps its id, so the bank's duplicate
  // check catches a second upload. Day and amount first: the id is cut at 35.
  const messageId = `UTL-${today.replace(/-/g, '').slice(2)}-${Math.round(amount * 100)}-${resolution.debtor.org_number}`

  let xml: string
  try {
    xml = generateSupplierPain001(
      supplierPain001Debtor(resolution.debtor),
      [
        {
          payee: { type: 'bank_account', clearing, account },
          payeeName: name,
          amount,
          paymentDate: nextBankDayIso(today),
          // Written as the free text message to the payee.
          reference: { type: 'invoice_number', value: message },
        },
      ],
      { messageId, createdAt: new Date().toISOString() },
    )
  } catch (err) {
    if (err instanceof PayeeAccountError) return { ok: false, code: 'VALIDATION_ERROR', messageSv: err.message }
    throw err
  }

  const written = await writeCompanySettings(ctx, {
    owner_payout_name: name,
    owner_payout_clearing: clearing,
    owner_payout_account: account,
  })
  if (!written.ok) return written
  return { ok: true, data: { xml, filename: `pain001_utlagg_${today}.xml` } }
}
