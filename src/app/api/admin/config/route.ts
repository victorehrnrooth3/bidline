import { jsonError, readJsonBody } from '@/lib/api-helpers'
import { requireAdmin } from '@/lib/admin-auth'
import { adminConfigBodySchema, firstIssueMessage } from '@/lib/config'
import { createServiceRoleSupabaseClient } from '@/lib/supabase'
import type { Venue } from '@/lib/types'

/**
 * Save venue config (step 05, deliverables 2 + 6): validates the body with
 * the authoritative zod schema (src/lib/config.ts) and writes venues.name /
 * venues.config via the service-role client. Guest pages pick the change up
 * without manual DB edits: the waiting screen re-fetches on the realtime
 * venues subscription, and the landing page reads the venue at request time.
 *
 * Requires a valid admin key (Authorization: Bearer <ADMIN_KEY>).
 */
export async function PUT(request: Request) {
  const unauthorized = requireAdmin(request)
  if (unauthorized) return unauthorized

  const body = await readJsonBody(request)
  if (body === null || typeof body !== 'object') {
    return jsonError('Invalid request body.', 400)
  }

  const parsed = adminConfigBodySchema.safeParse(body)
  if (!parsed.success) {
    return jsonError(firstIssueMessage(parsed.error), 400)
  }

  const supabase = createServiceRoleSupabaseClient()

  const { data: venue, error: venueError } = await supabase
    .from('venues')
    .select('id')
    .limit(1)
    .maybeSingle()
    .overrideTypes<Pick<Venue, 'id'>, { merge: false }>()

  if (venueError) {
    return jsonError(`Could not read the venue: ${venueError.message}`, 500)
  }
  if (!venue) {
    return jsonError('No venue configured.', 404)
  }

  const { error: updateError } = await supabase
    .from('venues')
    .update({ name: parsed.data.name, config: parsed.data.config })
    .eq('id', venue.id)

  if (updateError) {
    return jsonError(`Could not save the config: ${updateError.message}`, 500)
  }

  return Response.json({ ok: true })
}
