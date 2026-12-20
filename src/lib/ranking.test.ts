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

  it('sets effective bid = cash + credits (credits are 0 until step 07)', () => {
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
