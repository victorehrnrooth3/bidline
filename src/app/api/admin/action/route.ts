import { asNonEmptyString, jsonError, readJsonBody } from '@/lib/api-helpers'
import { requireAdmin } from '@/lib/admin-auth'
import { enqueueNextNotifications } from '@/lib/outbox'
import { refreshNextLock } from '@/lib/refresh-next'
import { createServiceRoleSupabaseClient } from '@/lib/supabase'
import type { AdminAction, QueueEntry, Venue } from '@/lib/types'

/**
 * Admin queue actions (step 05, deliverable 4) — all server-side, service
 * role, admin-key verified:
 *
 * - seat       → admin_close_entry(entryId, 'seated')
 * - remove     → admin_close_entry(entryId, 'removed')
 * - skip-next  → the locked entry set to 'removed' (verified locked first)
 * - lock       → admin_manual_lock(venueId, entryId) — simple-mode manual
 *                lock; the newly locked guest is notified per step 04 via
 *                the client's realtime lock detection, and per step 06 via
 *                the notification outbox (enqueued below when the RPC
 *                reports a NEW lock acquisition)
 * - reset      → admin_reset_queue(venueId) — all waiting entries removed
 *
 * Every action releases locks as needed (inside the RPCs) and then triggers
 * the step-04 refresh (handover) in-process, same as the guest mutation
 * routes. Contact/outbox purge happens inside the RPCs via the shared
 * purge_entry_data helper (deliverable 5, MASTER.md §8).
 *
 * Requires a valid admin key (Authorization: Bearer <ADMIN_KEY>).
 */
export async function POST(request: Request) {
  const unauthorized = requireAdmin(request)
  if (unauthorized) return unauthorized

  const body = await readJsonBody(request)
  if (body === null || typeof body !== 'object') {
    return jsonError('Invalid request body.', 400)
  }

  const { action, entryId } = body as Record<string, unknown>
  const actionStr = asNonEmptyString(action) as AdminAction | null
  const entryIdStr = asNonEmptyString(entryId)

  const validActions: AdminAction[] = [
    'seat',
    'remove',
    'skip-next',
    'lock',
    'reset',
  ]
  if (!actionStr || !validActions.includes(actionStr)) {
    return jsonError('Unknown action.', 400)
  }
  if (actionStr !== 'reset' && !entryIdStr) {
    return jsonError('Missing entry id.', 400)
  }

  const supabase = createServiceRoleSupabaseClient()

  // Single venue for now — multi-venue is deferred (MASTER.md §12).
  // config is needed to render the outbox message on a manual lock (step 06).
  const { data: venue, error: venueError } = await supabase
    .from('venues')
    .select('id, config')
    .limit(1)
    .maybeSingle()
    .overrideTypes<Pick<Venue, 'id' | 'config'>, { merge: false }>()

  if (venueError) {
    return jsonError(`Could not read the venue: ${venueError.message}`, 500)
  }
  if (!venue) {
    return jsonError('No venue configured.', 404)
  }

  if (actionStr === 'reset') {
    const { error: rpcError } = await supabase.rpc('admin_reset_queue', {
      p_venue_id: venue.id,
    })
    if (rpcError) return jsonError(rpcError.message, 400)
  } else if (actionStr === 'lock') {
    // Narrows entryIdStr to string (the shared validation above already
    // rejected a missing id for every non-reset action).
    if (!entryIdStr) return jsonError('Missing entry id.', 400)

    const { data: didLock, error: rpcError } = await supabase.rpc(
      'admin_manual_lock',
      {
        p_venue_id: venue.id,
        p_entry_id: entryIdStr,
      },
    )
    if (rpcError) return jsonError(rpcError.message, 400)

    // Step 06: enqueue the outbox notifications — exactly once per lock
    // acquisition. admin_manual_lock returns true only when THIS call newly
    // acquired the lock (re-locking the already-locked entry is an idempotent
    // no-op returning false — see supabase/step-06-notification-outbox.sql).
    // A notification failure must not fail the action itself — log and
    // continue.
    if (didLock === true) {
      try {
        await enqueueNextNotifications(supabase, venue, entryIdStr)
      } catch (error) {
        console.error('outbox enqueue after manual lock failed:', error)
      }
    }
  } else {
    // seat / remove / skip-next all close the entry; skip-next additionally
    // requires the entry to currently hold the lock.
    if (actionStr === 'skip-next') {
      const { data: entry, error: entryError } = await supabase
        .from('queue_entries')
        .select('id, status, locked_next')
        .eq('id', entryIdStr)
        .maybeSingle()
        .overrideTypes<
          Pick<QueueEntry, 'id' | 'status' | 'locked_next'>,
          { merge: false }
        >()

      if (entryError) {
        return jsonError(`Could not read the entry: ${entryError.message}`, 500)
      }
      if (!entry || entry.status !== 'waiting' || !entry.locked_next) {
        return jsonError('This entry is not the locked next entry.', 400)
      }
    }

    const status = actionStr === 'seat' ? 'seated' : 'removed'
    const { error: rpcError } = await supabase.rpc('admin_close_entry', {
      p_entry_id: entryIdStr,
      p_status: status,
    })
    if (rpcError) return jsonError(rpcError.message, 400)
  }

  // Handover: lock the new top-ranked entry when the action freed the lock
  // (idempotent no-op otherwise — e.g. after a manual lock or empty reset).
  try {
    await refreshNextLock()
  } catch (error) {
    console.error('refresh-next after admin action failed:', error)
  }

  return Response.json({ ok: true })
}
