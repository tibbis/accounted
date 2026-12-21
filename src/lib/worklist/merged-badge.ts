import type { SupabaseClient } from '@supabase/supabase-js'
import { ofLiveCompanies } from '@/lib/company/live-company'
import { getWorklistCounts } from './aggregate'
import type { WorklistCounts } from './types'

export interface MergedWorklistBadge {
  /** Sum of Att göra across every membership (what the PWA icon shows). */
  total: number
  /** Per-company breakdown (debug / future UI). */
  byCompany: Array<{ companyId: string; total: number; counts: WorklistCounts }>
}

/**
 * Att göra total across every company the caller belongs to.
 * The document inbox is on every plan, so each company's worklist total counts in full.
 */
export async function getMergedWorklistBadgeTotal(
  supabase: SupabaseClient,
  companyIds: string[],
): Promise<MergedWorklistBadge> {
  const ids = [...new Set(companyIds.filter(Boolean))]
  if (ids.length === 0) return { total: 0, byCompany: [] }

  const perCompany = await Promise.all(
    ids.map(async (companyId) => {
      const counts = await getWorklistCounts(supabase, companyId)
      return { companyId, counts }
    }),
  )

  const byCompany = perCompany.map(({ companyId, counts }) => ({
    companyId,
    counts,
    total: counts.total,
  }))

  return {
    total: byCompany.reduce((sum, row) => sum + row.total, 0),
    byCompany,
  }
}

/** Active, non-archived memberships for a user. */
export async function listMemberCompanyIds(
  supabase: SupabaseClient,
  userId: string,
): Promise<string[]> {
  const { data, error } = await ofLiveCompanies(
    supabase
      .from('company_members')
      .select('company_id, companies!inner(archived_at)')
      .eq('user_id', userId),
  )

  if (error || !data) return []
  return data.map((row) => row.company_id as string)
}
