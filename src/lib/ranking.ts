/**
 * Queue ranking (MASTER.md §4) — pure functions: no side effects, no DB
 * calls, `now` injected. All money math in integer cents.
 *
 * Implemented in step 02; wait credits (MASTER.md §6) arrived in step 07 via
 * computeWaitCreditsCents() below — rankEntries threads `config` and `now`
 * through, so credits feed every ranking consumer (guest queue view, admin
 * state route, server-side lock refresh) with no other changes.
 */

import type { QueueEntry, RankedEntry, VenueConfig } from './types'

/**
 * Accrued wait credits in cents for one entry (MASTER.md §6, step 07):
 *
 *   waitedMinutes   = floor((now - joinedAt) / 60000)
 *   billableMinutes = max(0, waitedMinutes - gracePeriodMinutes)
 *   credits         = min(floor(billableMinutes / creditIntervalMinutes)
 *                           * creditAmountCents,
 *                         maxCreditsCents ?? infinity)
 *   if !waiterEnabled: credits = 0
 *
 * Credits are computed, never stored — config changes apply retroactively
 * and leaving/rejoining resets them (a new joined_at). Clock skew (now
 * before joined_at) yields a negative waitedMinutes, clamped to 0 credits
 * by the billableMinutes floor.
 */
export function computeWaitCreditsCents(
  entry: QueueEntry,
  config: VenueConfig,
  now: Date,
): number {
  if (!config.waiterEnabled) return 0
  const waitedMinutes = Math.floor(
    (now.getTime() - new Date(entry.joined_at).getTime()) / 60_000,
  )
  const billableMinutes = Math.max(
    0,
    waitedMinutes - config.gracePeriodMinutes,
  )
  const accrued =
    Math.floor(billableMinutes / config.creditIntervalMinutes) *
    config.creditAmountCents
  return Math.min(accrued, config.maxCreditsCents ?? Number.POSITIVE_INFINITY)
}

/**
 * Rank entries per MASTER.md §4:
 * 1. Locked entries first, ordered by locked_at ascending
 *    (earliest locked = first served).
 * 2. Effective bid (cash + wait credits) descending.
 * 3. Joined-at ascending — breaks ties.
 *
 * Callers pass the entries to rank; public queue views pass only
 * status = 'waiting' entries. Returns a new array with `position` (1-based),
 * `waitCreditsCents` and `effectiveBidCents` set on each entry.
 */
export function rankEntries(
  entries: QueueEntry[],
  config: VenueConfig,
  now: Date,
): RankedEntry[] {
  const ranked: RankedEntry[] = entries.map((entry) => {
    const waitCreditsCents = computeWaitCreditsCents(entry, config, now)
    return {
      ...entry,
      position: 0,
      waitCreditsCents,
      effectiveBidCents: entry.cash_bid_cents + waitCreditsCents,
    }
  })

  ranked.sort((a, b) => {
    // 1. Locked entries first.
    if (a.locked_next !== b.locked_next) {
      return a.locked_next ? -1 : 1
    }
    if (a.locked_next && b.locked_next) {
      // Both locked: earliest locked_at first (defensive fallback to
      // joined_at if locked_at is somehow null).
      const aLock = a.locked_at ?? a.joined_at
      const bLock = b.locked_at ?? b.joined_at
      if (aLock !== bLock) return aLock < bLock ? -1 : 1
      return compareJoinedAt(a, b)
    }
    // 2. Effective bid descending.
    if (a.effectiveBidCents !== b.effectiveBidCents) {
      return b.effectiveBidCents - a.effectiveBidCents
    }
    // 3. Joined-at ascending.
    return compareJoinedAt(a, b)
  })

  return ranked.map((entry, index) => ({ ...entry, position: index + 1 }))
}

function compareJoinedAt(a: QueueEntry, b: QueueEntry): number {
  if (a.joined_at === b.joined_at) return 0
  return a.joined_at < b.joined_at ? -1 : 1
}

/**
 * Simple-mode lock-refresh rule (MASTER.md §3, step 04 deliverable 1):
 * given the ranked waiting entries, returns the entry to lock as "next",
 * or null when the refresh must no-op:
 * - no waiting entries, or
 * - a lock already exists (idempotent — concurrent refreshes re-check
 *   inside the lock_next_entry transaction, so the loser no-ops there too).
 *
 * Tables-mode assignment (step 08) does not use this; the venue-mode check
 * happens in the caller (src/lib/refresh-next.ts).
 */
export function selectLockCandidate(ranked: RankedEntry[]): RankedEntry | null {
  if (ranked.length === 0) return null
  if (ranked.some((entry) => entry.locked_next)) return null
  return ranked[0]
}
