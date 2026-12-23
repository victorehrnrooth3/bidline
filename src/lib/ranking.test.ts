import { describe, expect, it } from 'vitest'
import { computeWaitCreditsCents, rankEntries, selectLockCandidate } from './ranking'
import type { QueueEntry, VenueConfig } from './types'

// MASTER.md §11 defaults (simple mode, waiter disabled) — same as the seed.
const config: VenueConfig = {
  bidIncrementsCents: [100, 200, 500],
  waiterEnabled: false,
  gracePeriodMinutes: 20,
  creditIntervalMinutes: 10,
  creditAmountCents: 50,
  maxCreditsCents: 300,
  acceptingJoins: true,
  venueMode: 'simple',
  seatPolicy: 'bestFit',
  responseWindowMinutes: 10,
  nextMessageTemplate:
    "You're next! Make your way over in the next {{minutes}} minutes to keep your place.",
}

const now = new Date('2025-01-01T12:40:00.000Z')

let seq = 0
function entry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  seq += 1
  return {
    id: `entry-${seq}`,
    venue_id: 'venue-1',
    first_name: 'Anna',
    display_name: 'Anna',
    party_size: 2,
    cash_bid_cents: 0,
    joined_at: '2025-01-01T12:00:00.000Z',
    status: 'waiting',
    locked_next: false,
    locked_at: null,
    accepted_at: null,
    assigned_table_id: null,
    ...overrides,
  }
}

describe('rankEntries', () => {
  it('returns an empty list for no entries', () => {
    expect(rankEntries([], config, now)).toEqual([])
  })

  it('orders by effective bid descending', () => {
    const low = entry({ id: 'low', cash_bid_cents: 100 })
    const high = entry({ id: 'high', cash_bid_cents: 500 })
    const mid = entry({ id: 'mid', cash_bid_cents: 200 })

    const ranked = rankEntries([low, high, mid], config, now)

    expect(ranked.map((e) => e.id)).toEqual(['high', 'mid', 'low'])
    expect(ranked.map((e) => e.position)).toEqual([1, 2, 3])
  })

  it('breaks effective-bid ties by joined-at ascending', () => {
    const later = entry({
      id: 'later',
      cash_bid_cents: 300,
      joined_at: '2025-01-01T12:30:00.000Z',
    })
    const earlier = entry({
      id: 'earlier',
      cash_bid_cents: 300,
      joined_at: '2025-01-01T11:50:00.000Z',
    })

    const ranked = rankEntries([later, earlier], config, now)

    expect(ranked.map((e) => e.id)).toEqual(['earlier', 'later'])
  })

  it('ranks a locked entry above all non-locked entries regardless of bids', () => {
    const locked = entry({
      id: 'locked',
      cash_bid_cents: 0,
      locked_next: true,
      locked_at: '2025-01-01T12:05:00.000Z',
    })
    const bigBidder = entry({ id: 'big', cash_bid_cents: 100_000 })

    const ranked = rankEntries([bigBidder, locked], config, now)

    expect(ranked[0].id).toBe('locked')
    expect(ranked[0].position).toBe(1)
    expect(ranked[1].id).toBe('big')
  })

  it('orders multiple locked entries by locked_at ascending', () => {
    const lockedLater = entry({
      id: 'locked-later',
      locked_next: true,
      locked_at: '2025-01-01T12:20:00.000Z',
      cash_bid_cents: 999,
    })
    const lockedEarlier = entry({
      id: 'locked-earlier',
      locked_next: true,
      locked_at: '2025-01-01T12:05:00.000Z',
      cash_bid_cents: 0,
    })
    const waiting = entry({ id: 'waiting', cash_bid_cents: 50_000 })

    const ranked = rankEntries([lockedLater, waiting, lockedEarlier], config, now)

    expect(ranked.map((e) => e.id)).toEqual([
      'locked-earlier',
      'locked-later',
      'waiting',
    ])
  })

  it('sets effective bid = cash + credits (0 while the waiter is disabled)', () => {
    const e = entry({ cash_bid_cents: 250 })
    const [ranked] = rankEntries([e], config, now)

    expect(ranked.waitCreditsCents).toBe(0)
    expect(ranked.effectiveBidCents).toBe(250)
    expect(computeWaitCreditsCents(e, config, now)).toBe(0)
  })

  it('does not mutate the input entries', () => {
    const e = entry({ cash_bid_cents: 100 })
    const snapshot = { ...e }
    rankEntries([e], config, now)
    expect(e).toEqual(snapshot)
  })

  it('after a bid, a higher effective bid ranks above a lower one regardless of joined-at (step 03)', () => {
    const earlier = entry({
      id: 'earlier',
      cash_bid_cents: 0,
      joined_at: '2025-01-01T11:50:00.000Z',
    })
    const later = entry({
      id: 'later',
      cash_bid_cents: 0,
      joined_at: '2025-01-01T12:30:00.000Z',
    })

    // Before bidding: equal effective bids → joined-at ascending.
    expect(rankEntries([earlier, later], config, now).map((e) => e.id)).toEqual([
      'earlier',
      'later',
    ])

    // The later joiner bids €1 (increment_bid) → the higher effective bid
    // wins despite the later joined-at (MASTER.md §4).
    const laterAfterBid = { ...later, cash_bid_cents: 100 }
    const ranked = rankEntries([earlier, laterAfterBid], config, now)
    expect(ranked.map((e) => e.id)).toEqual(['later', 'earlier'])
    expect(ranked[0].position).toBe(1)
    expect(ranked[0].effectiveBidCents).toBe(100)
  })

  // --- Step 04 (next lock) ---------------------------------------------------

  it('step 04: a locked entry always ranks #1 regardless of others\' bids', () => {
    const locked = entry({
      id: 'locked',
      cash_bid_cents: 0,
      locked_next: true,
      locked_at: '2025-01-01T12:05:00.000Z',
    })
    const bigBidder = entry({ id: 'big', cash_bid_cents: 100_000 })
    const biggerBidder = entry({ id: 'bigger', cash_bid_cents: 500_000 })

    const ranked = rankEntries([bigBidder, locked, biggerBidder], config, now)

    expect(ranked[0].id).toBe('locked')
    expect(ranked[0].position).toBe(1)
    expect(ranked.slice(1).map((e) => e.id)).toEqual(['bigger', 'big'])
  })

  it('step 04: refresh no-ops while a lock exists (selectLockCandidate)', () => {
    const locked = entry({
      id: 'locked',
      locked_next: true,
      locked_at: '2025-01-01T12:05:00.000Z',
    })
    const waiting = entry({ id: 'waiting', cash_bid_cents: 100_000 })

    const ranked = rankEntries([locked, waiting], config, now)

    // A lock already exists → the refresh must not lock anyone else.
    expect(selectLockCandidate(ranked)).toBeNull()
    expect(selectLockCandidate([])).toBeNull()
  })

  it('step 04: handover — after the locked entry leaves waiting, the refresh locks the new top-ranked entry', () => {
    const locked = entry({
      id: 'locked',
      cash_bid_cents: 0,
      locked_next: true,
      locked_at: '2025-01-01T12:05:00.000Z',
      joined_at: '2025-01-01T11:50:00.000Z',
    })
    const highBid = entry({
      id: 'high-bid',
      cash_bid_cents: 700,
      joined_at: '2025-01-01T12:30:00.000Z',
    })
    const earlyBird = entry({
      id: 'early-bird',
      cash_bid_cents: 0,
      joined_at: '2025-01-01T11:55:00.000Z',
    })

    // While the lock exists, the refresh no-ops.
    const withLock = rankEntries([locked, highBid, earlyBird], config, now)
    expect(selectLockCandidate(withLock)).toBeNull()

    // The locked entry leaves 'waiting' (reject/leave/seated) → it is no
    // longer in the ranked list; the refresh locks the new top-ranked
    // entry: highest effective bid wins (high-bid, 700 > 0).
    const afterLeave = rankEntries([highBid, earlyBird], config, now)
    const candidate = selectLockCandidate(afterLeave)
    expect(candidate?.id).toBe('high-bid')

    // ...and once that candidate is locked, the next refresh no-ops again.
    const afterHandover = rankEntries(
      [
        { ...highBid, locked_next: true, locked_at: '2025-01-01T12:41:00.000Z' },
        earlyBird,
      ],
      config,
      now,
    )
    expect(selectLockCandidate(afterHandover)).toBeNull()
    expect(afterHandover[0].id).toBe('high-bid')
  })

  it('step 04: handover tie-break — equal bids after a leave go to the earlier joiner', () => {
    const later = entry({
      id: 'later',
      cash_bid_cents: 200,
      joined_at: '2025-01-01T12:30:00.000Z',
    })
    const earlier = entry({
      id: 'earlier',
      cash_bid_cents: 200,
      joined_at: '2025-01-01T12:00:00.000Z',
    })

    const candidate = selectLockCandidate(rankEntries([later, earlier], config, now))
    expect(candidate?.id).toBe('earlier')
  })
})

// --- Step 07 (wait credits, MASTER.md §6) -----------------------------------

// The acceptance-criteria config: waiter enabled, grace 20 min, 50 cents per
// 10 min, cap 300 cents.
const waiterConfig: VenueConfig = { ...config, waiterEnabled: true }

describe('computeWaitCreditsCents (step 07)', () => {
  it('returns 0 when the waiter is disabled, however long the wait', () => {
    const e = entry({ joined_at: '2025-01-01T09:00:00.000Z' })
    expect(computeWaitCreditsCents(e, config, now)).toBe(0)
  })

  it('returns 0 within the grace period, including exactly at its edge', () => {
    const insideGrace = entry({ joined_at: '2025-01-01T12:25:00.000Z' }) // 15 min
    const atGraceEdge = entry({ joined_at: '2025-01-01T12:20:00.000Z' }) // 20 min
    expect(computeWaitCreditsCents(insideGrace, waiterConfig, now)).toBe(0)
    expect(computeWaitCreditsCents(atGraceEdge, waiterConfig, now)).toBe(0)
  })

  it('applies floor behavior at exact interval boundaries', () => {
    // grace 20, interval 10, amount 50; now = 12:40.
    const waited29 = entry({ joined_at: '2025-01-01T12:11:00.000Z' }) // billable 9
    const waited30 = entry({ joined_at: '2025-01-01T12:10:00.000Z' }) // billable 10
    const waited39 = entry({ joined_at: '2025-01-01T12:01:00.000Z' }) // billable 19
    const waited40 = entry({ joined_at: '2025-01-01T12:00:00.000Z' }) // billable 20
    expect(computeWaitCreditsCents(waited29, waiterConfig, now)).toBe(0)
    expect(computeWaitCreditsCents(waited30, waiterConfig, now)).toBe(50)
    expect(computeWaitCreditsCents(waited39, waiterConfig, now)).toBe(50)
    expect(computeWaitCreditsCents(waited40, waiterConfig, now)).toBe(100)
  })

  it('acceptance: 45 minutes waiting → exactly €1.00 (100 cents)', () => {
    const e = entry({ joined_at: '2025-01-01T11:55:00.000Z' }) // billable 25 → 2 intervals
    expect(computeWaitCreditsCents(e, waiterConfig, now)).toBe(100)
  })

  it('applies the cap (acceptance: 200 minutes → €3.00 cap, not €9.00)', () => {
    const e = entry({ joined_at: '2025-01-01T09:20:00.000Z' }) // billable 180 → 18 × 50 = 900
    expect(computeWaitCreditsCents(e, waiterConfig, now)).toBe(300)
  })

  it('treats a null cap as uncapped', () => {
    const e = entry({ joined_at: '2025-01-01T09:20:00.000Z' })
    const uncapped: VenueConfig = { ...waiterConfig, maxCreditsCents: null }
    expect(computeWaitCreditsCents(e, uncapped, now)).toBe(900)
  })

  it('returns 0 when now is before joined_at (clock skew)', () => {
    const e = entry({ joined_at: '2025-01-01T13:00:00.000Z' })
    expect(computeWaitCreditsCents(e, waiterConfig, now)).toBe(0)
  })

  it('applies config changes retroactively — credits are computed, never stored', () => {
    const e = entry({ joined_at: '2025-01-01T11:55:00.000Z' })
    expect(computeWaitCreditsCents(e, config, now)).toBe(0)
    expect(computeWaitCreditsCents(e, waiterConfig, now)).toBe(100)
    // A harsher config retroactively lowers the same entry's credits.
    const harsher: VenueConfig = { ...waiterConfig, creditAmountCents: 10 }
    expect(computeWaitCreditsCents(e, harsher, now)).toBe(20)
  })
})

describe('rankEntries with wait credits (step 07)', () => {
  it('ranks by cash + credits for non-locked entries', () => {
    const longWaiter = entry({
      id: 'long-waiter',
      cash_bid_cents: 0,
      joined_at: '2025-01-01T11:55:00.000Z', // credits 100
    })
    const cashBidder = entry({
      id: 'cash-bidder',
      cash_bid_cents: 50,
      joined_at: '2025-01-01T12:35:00.000Z', // credits 0
    })

    const ranked = rankEntries([cashBidder, longWaiter], waiterConfig, now)

    expect(ranked.map((e) => e.id)).toEqual(['long-waiter', 'cash-bidder'])
    expect(ranked[0].effectiveBidCents).toBe(100)
    expect(ranked[1].effectiveBidCents).toBe(50)
  })

  it('still breaks effective-bid ties (cash + credits) by joined-at ascending', () => {
    const earlier = entry({
      id: 'earlier',
      cash_bid_cents: 100,
      joined_at: '2025-01-01T11:40:00.000Z', // credits 200 → effective 300
    })
    const later = entry({
      id: 'later',
      cash_bid_cents: 300,
      joined_at: '2025-01-01T12:30:00.000Z', // credits 0 → effective 300
    })

    const ranked = rankEntries([later, earlier], waiterConfig, now)

    expect(ranked[0].effectiveBidCents).toBe(300)
    expect(ranked[1].effectiveBidCents).toBe(300)
    expect(ranked.map((e) => e.id)).toEqual(['earlier', 'later'])
  })

  it('a locked entry stays #1 even when another entry\'s credits exceed its effective bid', () => {
    const locked = entry({
      id: 'locked',
      cash_bid_cents: 0,
      joined_at: '2025-01-01T12:35:00.000Z', // credits 0 → effective 0
      locked_next: true,
      locked_at: '2025-01-01T12:05:00.000Z',
    })
    const creditRich = entry({
      id: 'credit-rich',
      cash_bid_cents: 0,
      joined_at: '2025-01-01T09:20:00.000Z', // credits 300 (capped) → effective 300
    })

    const ranked = rankEntries([creditRich, locked], waiterConfig, now)

    expect(ranked[0].id).toBe('locked')
    expect(ranked[0].position).toBe(1)
    expect(ranked[1].id).toBe('credit-rich')
    expect(ranked[1].effectiveBidCents).toBeGreaterThan(
      ranked[0].effectiveBidCents,
    )
  })

  it('with waiterEnabled = false, ranking is identical to pre-step-07 behavior', () => {
    const a = entry({ id: 'a', cash_bid_cents: 100, joined_at: '2025-01-01T11:00:00.000Z' })
    const b = entry({ id: 'b', cash_bid_cents: 100, joined_at: '2025-01-01T12:00:00.000Z' })
    const c = entry({ id: 'c', cash_bid_cents: 500, joined_at: '2025-01-01T12:30:00.000Z' })

    const ranked = rankEntries([a, b, c], config, now)

    expect(ranked.every((e) => e.waitCreditsCents === 0)).toBe(true)
    expect(ranked.map((e) => e.id)).toEqual(['c', 'a', 'b'])
  })
})
