import { asNonEmptyString, jsonError, readJsonBody } from '@/lib/api-helpers'
import { refreshNextLock } from '@/lib/refresh-next'
import { createServerSupabaseClient } from '@/lib/supabase'

/**
 * Reject spot (step 04, deliverable 6): the reject_spot RPC sets
 * status = 'left', releases the lock and purges contact/outbox rows; this
 * route then invokes the refresh server-side so the handover locks the new
 * top-ranked entry immediately. The client clears localStorage and routes
 * to / on success.
 */
export async function POST(request: Request) {
  const body = await readJsonBody(request)
  if (body === null || typeof body !== 'object') {
    return jsonError('Invalid request body.', 400)
  }

  const entryIdStr = asNonEmptyString(
    (body as Record<string, unknown>).entryId,
  )
  if (!entryIdStr) {
    return jsonError('Missing entry id.', 400)
  }

  const supabase = await createServerSupabaseClient()
  const { error: rpcError } = await supabase.rpc('reject_spot', {
    p_entry_id: entryIdStr,
  })

  if (rpcError) {
    return jsonError(rpcError.message, 400)
  }

  try {
    await refreshNextLock()
  } catch (error) {
    console.error('refresh-next after reject failed:', error)
  }

  return Response.json({ ok: true })
}
