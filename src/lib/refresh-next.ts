/**
 * Server-only next-lock refresh (step 04, deliverables 1–3) — implements
 * the MASTER.md §3 simple-mode rule using the shared src/lib/ranking.ts:
 * if no waiting entry is locked and at least one waiting entry exists,
 * lock the top-ranked one.
 *
 * Invoked ONLY server-side:
 * - in-process from the mutation routes (/api/join, /api/bid, /api/leave,
 *   /api/reject) after their RPC succeeds — "server-only invocation from
 *   mutation paths" (deliverable 3); step 05 admin routes wire into this
 *   same function;
 * - from POST /api/refresh-next, which requires the CRON_SECRET bearer
 *   token (the 15–30 s scheduled call).
 *
 * The lock write itself goes through the lock_next_entry RPC, which
 * re-checks inside one transaction (venue row FOR UPDATE serializes
 * concurrent refreshes; existing lock / tables mode / stale candidate all
 * no-op), so two concurrent refreshes never produce two locked entries.
 * That RPC is granted to service_role only — hence the service-role client
 * here, which also throws if this module ever reaches a browser bundle.
 *
 * Step 06 hooks the outbox enqueue onto `newlyLocked` (exactly once per
 * lock acquisition); step 08 adds the tables-mode assignment run next to
 * this module.
 */

import { rankEntries, selectLockCandidate } from './ranking'
import { createServiceRoleSupabaseClient } from './supabase'
import type { QueueEntry, Venue } from './types'

export interface RefreshNextResult {
  /** Entry id holding the lock after this run, when one is known. */
  lockedEntryId: string | null
  /** True only when THIS run acquired the lock (step 06 outbox hook). */
  newlyLocked: boolean
}

type VenueStub = Pick<Venue, 'id' | 'name' | 'config'>

export async function refreshNextLock(): Promise<RefreshNextResult> {
  const supabase = createServiceRoleSupabaseClient()

  // Single venue for now — multi-venue is deferred (MASTER.md §12).
  const { data: venue, error: venueError } = await supabase
    .from('venues')
    .select('id, name, config')
    .limit(1)
    .maybeSingle()
    .overrideTypes<VenueStub, { merge: false }>()

  if (venueError) {
    throw new Error(`refresh-next: could not read venue: ${venueError.message}`)
  }
  if (!venue) {
    return { lockedEntryId: null, newlyLocked: false }
  }

  // Simple mode only — tables-mode assignment arrives in step 08.
  if (venue.config.venueMode === 'tables') {
    return { lockedEntryId: null, newlyLocked: false }
  }

  const { data: entries, error: entriesError } = await supabase
    .from('queue_entries')
    .select('*')
    .eq('venue_id', venue.id)
    .eq('status', 'waiting')
    .overrideTypes<QueueEntry[], { merge: false }>()

  if (entriesError) {
    throw new Error(`refresh-next: could not read queue: ${entriesError.message}`)
  }

  const ranked = rankEntries(entries ?? [], venue.config, new Date())
  const candidate = selectLockCandidate(ranked)

  if (!candidate) {
    // No waiting entries, or a lock already exists (idempotent no-op).
    const locked = ranked.find((entry) => entry.locked_next)
    return { lockedEntryId: locked?.id ?? null, newlyLocked: false }
  }

  // Transactional re-check + write. On conflict (another refresh locked
  // first, the candidate left, or the mode changed) this returns false
  // and the refresh no-ops.
  const { data: didLock, error: lockError } = await supabase.rpc(
    'lock_next_entry',
    {
      p_venue_id: venue.id,
      p_entry_id: candidate.id,
    },
  )

  if (lockError) {
    throw new Error(`refresh-next: lock_next_entry failed: ${lockError.message}`)
  }

  return didLock === true
    ? { lockedEntryId: candidate.id, newlyLocked: true }
    : { lockedEntryId: null, newlyLocked: false }
}
