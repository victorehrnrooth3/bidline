import { asNonEmptyString, jsonError, readJsonBody } from '@/lib/api-helpers'
import { refreshNextLock } from '@/lib/refresh-next'
import { createServerSupabaseClient } from '@/lib/supabase'

/**
 * Join (step 04 refactor, deliverables 2–3): the browser POSTs here instead
 * of calling the join_queue RPC directly, so the next-lock refresh runs
 * server-side in-process immediately after the join — "server-only
 * invocation from mutation paths". The RPC remains the data layer and
 * validates authoritatively; this route only checks the body shape.
 *
 * Because the refresh completes before the response, a guest joining an
 * empty queue is already locked as next when they land on /waiting
 * (step 04 acceptance criteria).
 */
export async function POST(request: Request) {
  const body = await readJsonBody(request)
  if (body === null || typeof body !== 'object') {
    return jsonError('Invalid request body.', 400)
  }

  const { entryId, venueId, firstName, partySize, email, phone } =
    body as Record<string, unknown>

  const entryIdStr = asNonEmptyString(entryId)
  const venueIdStr = asNonEmptyString(venueId)
  if (
    !entryIdStr ||
    !venueIdStr ||
    typeof firstName !== 'string' ||
    typeof partySize !== 'number' ||
    !Number.isInteger(partySize)
  ) {
    return jsonError('Missing or invalid join fields.', 400)
  }

  const supabase = await createServerSupabaseClient()
  const { error: rpcError } = await supabase.rpc('join_queue', {
    p_entry_id: entryIdStr,
    p_venue_id: venueIdStr,
    p_first_name: firstName,
    p_party_size: partySize,
    p_email: asNonEmptyString(email),
    p_phone: asNonEmptyString(phone),
  })

  if (rpcError) {
    return jsonError(rpcError.message, 400)
  }

  // Server-side refresh invocation (deliverable 2). A refresh failure must
  // not fail the join itself — the scheduled refresh (or the next mutation)
  // acquires the lock — so log and continue.
  try {
    await refreshNextLock()
  } catch (error) {
    console.error('refresh-next after join failed:', error)
  }

  return Response.json({ ok: true })
}
