/**
 * GET /api/payments/enable-banking/return
 *
 * Enable Banking sends the browser here after the person signs or cancels a
 * payment. The query carries `state` (the order's end-to-end id) and, on
 * failure, `error`. The truth of the payment is still read from the bank on
 * the poll; this route only sends the browser back to Betalningar with the
 * signing named, the same resume the Connect redirect uses.
 */

import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { paymentSigningReturnUrl } from '@/lib/payments/orders/return-url'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const state = url.searchParams.get('state')?.trim() || ''
  const error = url.searchParams.get('error')?.trim() || ''
  const origin = process.env.NEXT_PUBLIC_APP_URL || url.origin

  if (!state) {
    return NextResponse.redirect(new URL('/payments', origin))
  }

  const supabase = await createServiceClient()
  const { data, error: readError } = await supabase
    .from('payment_orders')
    .select('batch_id, end_to_end_id')
    .eq('end_to_end_id', state)
    .maybeSingle()
  if (readError) {
    return NextResponse.redirect(new URL('/payments', origin))
  }

  const batchId = data?.batch_id
  if (!batchId) {
    return NextResponse.redirect(new URL('/payments', origin))
  }

  const back = new URL(paymentSigningReturnUrl(origin, batchId))
  back.searchParams.set('state', batchId)
  back.searchParams.set('result', error ? 'error' : 'ok')
  if (error) back.searchParams.set('code', error.slice(0, 64).toUpperCase())
  return NextResponse.redirect(back)
}
