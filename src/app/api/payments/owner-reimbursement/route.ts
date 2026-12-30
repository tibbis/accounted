import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withRouteContext } from '@/lib/api/with-route-context'
import { validateBody } from '@/lib/api/validate'
import { sessionFailureResponse } from '@/lib/operations/session'
import { readOwnerReimbursementPrefill, saveOwnerPayoutAccount } from '@/lib/payments/orders/owner-reimbursement'

const SaveSchema = z.object({
  name: z.string().trim().min(1).max(70),
  clearing: z.string().trim().min(4).max(20),
  account: z.string().trim().min(2).max(30),
})

/** GET: the 2893 balance and the owner's saved private account, for Betala ut utlägg. */
export const GET = withRouteContext(
  'payments.owner_reimbursement',
  async (_request, { supabase, companyId, log, requestId }) => {
    const outcome = await readOwnerReimbursementPrefill({ supabase, companyId })
    if (!outcome.ok) return sessionFailureResponse(outcome, log, requestId)
    if (outcome.dryRun) return NextResponse.json({ data: outcome.preview })
    return NextResponse.json({ data: outcome.data })
  },
)

/** PUT: remember the owner's private account for the next reimbursement. */
export const PUT = withRouteContext(
  'payments.owner_reimbursement_save',
  async (request, { supabase, companyId, user, log, requestId }) => {
    const validation = await validateBody(request, SaveSchema)
    if (!validation.success) return validation.response
    const outcome = await saveOwnerPayoutAccount(
      { supabase, companyId, userId: user.id, log },
      validation.data,
    )
    if (!outcome.ok) return sessionFailureResponse(outcome, log, requestId)
    if (outcome.dryRun) return NextResponse.json({ data: outcome.preview })
    return NextResponse.json({ data: outcome.data })
  },
  { requireWrite: true },
)
