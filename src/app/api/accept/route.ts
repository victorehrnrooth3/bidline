import { asNonEmptyString, jsonError, readJsonBody } from '@/lib/api-helpers'
import { createServerSupabaseClient } from '@/lib/supabase'

/**
 * Accept spot (step 04, deliverable 6): the accept_spot RPC sets
 * accepted_at, only for the locked, waiting entry. No refresh is needed
 * here — accepting changes neither the ranking nor the lock.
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
  const { error: rpcError } = await supabase.rpc('accept_spot', {
    p_entry_id: entryIdStr,
  })

  if (rpcError) {
    return jsonError(rpcError.message, 400)
  }

  return Response.json({ ok: true })
}
