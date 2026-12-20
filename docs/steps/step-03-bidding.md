# Step 03 — Bidding

**Goal:** Guests can bid from the waiting screen using the venue-configured increments, watch
the queue re-rank live, and leave the queue.

**Depends on:** Step 02 (landing/join flow, waiting screen, live queue view, ranking module).

## Deliverables

1. Bid buttons on the waiting screen (near own entry / above the queue): one button per amount
   in `venue.config.bidIncrementsCents`, labeled in euros (`€1`, `€2`, `€5`). Visible only
   when the guest has an active entry.
2. Clicking a button atomically increments `cash_bid_cents` via a Postgres RPC
   `increment_bid(entry_id uuid, amount_cents integer)` (schema file or migration) that
   validates `amount_cents > 0` and updates only `waiting` entries — never read-modify-write
   from the client (race conditions).
3. Verify the queue re-ranks live for all connected clients after a bid (realtime from step 02).
4. "Leave queue" button on own entry → RPC sets `status = 'left'`; the entry disappears from
   everyone's view; `localStorage` id is cleared; the guest is routed back to `/`. (Lock
   release on leave is wired in step 04 when locks exist.)
5. Own entry displays its total cash bid (green) and current position ("You are #N — €X bid").
6. Add a ranking test: after a bid, a higher effective bid ranks above a lower one regardless
   of joined-at.

> **Note:** locks do not exist yet — until step 04, position #1 CAN be outbid. Expected.

## Acceptance criteria

- [ ] Buttons reflect `bidIncrementsCents` exactly; changing the config in the DB changes the
  buttons (after refetch/realtime update).
- [ ] With two guests bidding, the higher effective bid always ranks higher; exact ties break
  by joined-at (MASTER.md §4).
- [ ] Rapid repeated clicks don't lose increments (RPC atomicity).
- [ ] Leaving removes the entry for everyone, clears local state, and routes to `/`.
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Next lock, accept/reject, notifications (step 04), admin UI (step 05), email/SMS outbox
  (step 06), wait credits (step 07), tables (step 08).
- Real payments — bids are pledges (MASTER.md §12).
