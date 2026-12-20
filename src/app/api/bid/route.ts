import { asNonEmptyString, jsonError, readJsonBody } from '@/lib/api-helpers'
import { refreshNextLock } from '@/lib/refresh-next'
import { createServerSupabaseClient } from '@/lib/supabase'

/**
 * Bid (step 04 refactor, deliverables 2–3): server-side mutation path —
 * calls the increment_bid RPC, then invokes the next-lock refresh
 * in-process. The RPC validates amount_cents > 0 and that the entry is
 * still waiting; a bid can never displace a locked entry (MASTER.md §3).
 */
export async function POST(request: Request) {
  const body = await readJsonBody(request)
  if (body === null || typeof body !== 'object') {
    return jsonError('Invalid request body.', 400)
  }

  const { entryId, amountCents } = body as Record<string, unknown>
  const entryIdStr = asNonEmptyString(entryId)
  if (
    !entryIdStr ||
    typeof amountCents !== 'number' ||
    !Number.isInteger(amountCents) ||
    amountCents <= 0
  ) {
    return jsonError('Missing or invalid bid fields.', 400)
  }

  const supabase = await createServerSupabaseClient()
  const { error: rpcError } = await supabase.rpc('increment_bid', {
    entry_id: entryIdStr,
    amount_cents: amountCents,
  })

  if (rpcError) {
    return jsonError(rpcError.message, 400)
  }

  try {
    await refreshNextLock()
  } catch (error) {
    console.error('refresh-next after bid failed:', error)
  }

  return Response.json({ ok: true })
}
