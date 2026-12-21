import { jsonError } from '@/lib/api-helpers'
import { requireAdmin } from '@/lib/admin-auth'
import { createServiceRoleSupabaseClient } from '@/lib/supabase'
import type { EntryContact } from '@/lib/types'

/**
 * Contact click-to-reveal (step 05, deliverable 3, MASTER.md §8): returns
 * the FULL email/phone for one entry, fetched server-side via the
 * service-role client — the value is never shipped to the client bundle
 * ahead of time. Requires a valid admin key. Returns nulls when the entry
 * has no contact row (never provided, or already purged on close).
 */
export async function GET(request: Request) {
  const unauthorized = requireAdmin(request)
  if (unauthorized) return unauthorized

  const entryId = new URL(request.url).searchParams.get('entryId')
  if (!entryId) {
    return jsonError('Missing entry id.', 400)
  }

  const supabase = createServiceRoleSupabaseClient()
  const { data, error } = await supabase
    .from('entry_contacts')
    .select('entry_id, email, phone')
    .eq('entry_id', entryId)
    .maybeSingle()
    .overrideTypes<EntryContact, { merge: false }>()

  if (error) {
    return jsonError(`Could not read the contact: ${error.message}`, 500)
  }

  return Response.json({
    email: data?.email ?? null,
    phone: data?.phone ?? null,
  })
}
