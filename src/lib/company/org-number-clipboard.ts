/**
 * 10-digit organisationsnummer for bank AIS fields (SEB comma-list, paste).
 * A form whose org number is a personnummer is skipped: that stored number
 * is not an organisationsnummer.
 */

import { isEntityType, usesPersonnummerAsOrgNumber } from '@/lib/company/entity-type'

export interface OrgNumberCompany {
  org_number: string | null
  entity_type: string | null
}

function orgNumberIsPersonnummer(entityType: string | null): boolean {
  return isEntityType(entityType) && usesPersonnummerAsOrgNumber(entityType)
}

export function companyIdDigits(company: OrgNumberCompany): string | null {
  const digits = (company.org_number ?? '').replace(/\D/g, '')
  return digits.length === 10 ? digits : null
}

/** Unique 10-digit identifiers whose org number is not a personnummer, connecting company first, then siblings. */
export function companyIdPrefillList(
  company: OrgNumberCompany,
  siblings: readonly OrgNumberCompany[] = [],
): string[] {
  if (orgNumberIsPersonnummer(company.entity_type)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const row of [company, ...siblings]) {
    if (orgNumberIsPersonnummer(row.entity_type)) continue
    const digits = companyIdDigits(row)
    if (!digits || seen.has(digits)) continue
    seen.add(digits)
    out.push(digits)
  }
  return out
}

/** Comma-separated 10-digit numbers for the bank page, or null when there are none. */
export function companyIdClipboardValue(
  company: OrgNumberCompany,
  siblings: readonly OrgNumberCompany[] = [],
): string | null {
  const ids = companyIdPrefillList(company, siblings)
  return ids.length > 0 ? ids.join(',') : null
}

/** Copy the org-number list before leaving for the bank. Returns false if the browser refused. */
export async function writeCompanyIdClipboard(value: string | null): Promise<boolean> {
  if (!value) return false
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    // The browser refused the clipboard write; the caller treats false as "not copied".
    return false
  }
}
