import { asNonEmptyString, jsonError, readJsonBody } from '@/lib/api-helpers'
import { refreshNextLock } from '@/lib/refresh-next'
import { createServerSupabaseClient } from '@/lib/supabase'

/**
 * Leave queue (step 04, deliverable 7): the leave_queue RPC sets
 * status = 'left' and releases the lock fields; this route then invokes
 * the refresh server-side so the handover locks the new top-ranked entry
 * immediately (exactly once — the refresh is idempotent).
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
  const { error: rpcError } = await supabase.rpc('leave_queue', {
    p_entry_id: entryIdStr,
  })

  if (rpcError) {
    return jsonError(rpcError.message, 400)
  }

  try {
    await refreshNextLock()
  } catch (error) {
    console.error('refresh-next after leave failed:', error)
  }

  return Response.json({ ok: true })
}
