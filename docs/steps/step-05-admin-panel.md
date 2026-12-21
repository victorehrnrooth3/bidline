# Step 05 — Admin panel

**Goal:** The venue admin can configure Bidline and run the queue: see elapsed next-times and
masked contacts, mark seated, remove, skip next, manual lock, reset — with contact purge on
every close. (MASTER.md §7, §8, §11.)

**Depends on:** Step 04 (simple-mode lock exists; admin actions must trigger the refresh).

## Deliverables

1. `/admin` gated by an admin key: form asks for the key; verification server-side (route
   handler or server action) against `ADMIN_KEY` — never in the client bundle. On success,
   store a flag in `sessionStorage`.
2. **Config editing** (all of MASTER.md §11): venue name; `bidIncrementsCents` list editor
   (add/remove/reorder, euros→cents, positive ints, max 6, no duplicates); waiter params
   (zod-validated: non-negative ints, interval ≥ 1, cap incl. "no cap"); `acceptingJoins`
   toggle; `venueMode` toggle (simple/tables — tables UI arrives step 08; storing the config
   now is enough); `seatPolicy` toggle (`rankFirst` / `bestFit`; used from step 08);
   `responseWindowMinutes` (integer or
   "no timing requirement" = null); `nextMessageTemplate` text field with `{{minutes}}`
   placeholder help text.
3. **Queue overview table:** position, display name, party size, cash bid, joined-at, status, locked
   indicator with **live elapsed "next for X min"** (from `locked_at`), **over-window
   highlight** when elapsed > `responseWindowMinutes` (advisory only — no automatic action,
   MASTER.md §7), accepted indicator (`accepted_at`), and **masked contact** (email
   `j•••@domain.tld`, phone `+•• ••• •• 45`) with **click-to-reveal** — the full value is
   fetched server-side via the service-role client, never shipped to the client bundle.
4. **Actions per entry** (all server routes, service-role, admin-key verified):
   - **Mark seated** → `status = 'seated'`.
   - **Remove** → `status = 'removed'`.
   - **Skip next** → locked entry set to `removed`.
   - **Manual lock** (simple mode) → move the lock to a chosen waiting entry (previous locked
     entry returns to waiting, unlocked); the newly locked guest gets notified per step 04.
   - **Reset queue** → all `waiting` entries set to `removed`.
   Every action releases locks as needed and triggers the step-04 refresh (handover).
5. **Purge on close (MASTER.md §8):** every path that moves an entry out of `waiting`
   (seated/left/removed, including guest reject/leave from steps 03–04) deletes its
   `entry_contacts` row. Implement as one shared server-side helper used by all paths.
6. Config changes save to `venues.config`/`venues.name` and become visible on guest pages
   without manual DB edits. State in your summary how guest-page freshness is achieved.

## Acceptance criteria

- [ ] Wrong key rejected; right key grants access; key absent from the client bundle.
- [ ] Changing increments to `[250, 1000]` makes the waiting screen show `€2.50`/`€10.00`
  buttons; toggling `acceptingJoins` off disables the join button.
- [ ] Elapsed "next for X min" updates live and highlights when over `responseWindowMinutes`;
  setting the window to null removes the highlight and the timing requirement.
- [ ] Masked contact shows by default; click-to-reveal shows the full value; after the entry is
  closed (seated/removed), the `entry_contacts` row is gone (verify in DB).
- [ ] Marking the locked next as seated → new #1 auto-locked and notified (verify with a second
  browser session); Skip next → entry `removed` + handover; Manual lock moves the lock and
  notifies the chosen guest; Reset empties the queue.
- [ ] Invalid config input (negative, zero interval, duplicates) is rejected with a message.
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Email/SMS outbox (step 06), wait-credit ranking effects (step 07), tables management &
  tables-mode manual lock (step 08).

## Deviation from plan in production

Recorded after execution (source: the step-05 execution session, including the post-step mode-switch discussion). The plan above is unchanged.

- **MASTER.md §3 mode-switch semantics are not implemented** — deferred to step 08 per this step's "storing the config now is enough". Saving the config does not release locks, clear table assignments, reset tables, or trigger a refresh; switching `tables` → `simple` leaves entries unlocked until the next queue mutation. The user agreed to hold off; the switch-timing detail (refresh immediately at switch vs. on the next tick) is an open decision for step 08.
- The shared `purge_entry_data` helper also deletes `notification_outbox` rows — deliverable 5 mentions only `entry_contacts`. (This anticipated step 06's deliverable 5, making it a no-op there.)
- `admin_manual_lock` originally returned `true` even when re-locking the already-locked entry (idempotent no-op); step 06 re-created it to return `true` only on a new acquisition (see step-06 notes) — the plan text above still describes the old semantics.
- The step-04 cron backstop was discovered never to have been configured (found when a mode switch made auto-lock appear broken); auto-lock fires only on mutation paths.
- These step-05 changes were left uncommitted in the working tree (steps 02–04 were committed together as `cb48abc`).
- Lint: the new `react-hooks` rules flag `setState`-in-effect in `admin-panel.tsx` (and pre-existing step-02 files); left unfixed as out of scope.
