import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withRouteContext } from '@/lib/api/with-route-context'
import { validateBody } from '@/lib/api/validate'
import { fileResponse } from '@/lib/api/file-response'
import { sessionFailureResponse } from '@/lib/operations/session'
import { createOwnerReimbursementFile, readOwnerReimbursementPrefill } from '@/lib/payments/orders/owner-reimbursement'

const PayoutSchema = z.object({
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

/** POST: the pain.001 file that pays the balance to the owner's private account, which is remembered. */
export const POST = withRouteContext(
  'payments.owner_reimbursement_file',
  async (request, { supabase, companyId, user, log, requestId }) => {
    const validation = await validateBody(request, PayoutSchema)
    if (!validation.success) return validation.response
    const outcome = await createOwnerReimbursementFile(
      { supabase, companyId, userId: user.id, log },
      validation.data,
    )
    if (!outcome.ok) return sessionFailureResponse(outcome, log, requestId)
    if (outcome.dryRun) return NextResponse.json({ data: outcome.preview })
    return fileResponse(outcome.data.xml, {
      filename: outcome.data.filename,
      contentType: 'application/xml; charset=utf-8',
    })
  },
  { requireWrite: true },
)
