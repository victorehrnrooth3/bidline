# Step 02 — Landing page, join & waiting screen

**Goal:** Guests land on a landing page, enter their first name, party size (required) and
optionally email/phone, join the queue, and are taken to a waiting screen showing the live,
correctly-ranked queue with display names (duplicates disambiguated) and party sizes.

**Depends on:** Step 01 (running app, full schema, types, Supabase clients).

## Deliverables

1. `src/lib/ranking.ts`: pure `rankEntries(entries, config, now)` implementing MASTER.md §4 —
   locked entries first (by `lockedAt` asc; none exist yet, but implement the rule), then
   effective bid desc, then joined-at asc. Wait credits are 0 for now (step 07); structure the
   code so credits slot in cleanly.
2. Vitest tests for `rankEntries`: effective bid desc; tie-break joinedAt asc; a locked entry
   ranks above all non-locked entries regardless of bids; empty list.
3. `src/lib/names.ts` (pure functions + Vitest): `validateFirstName(input)` (trimmed, non-empty,
   1–30 chars) and `computeDisplayName(firstName, waitingFirstNames)` implementing the
   MASTER.md §8 disambiguation rule (case-insensitive duplicate counting, `(N)` suffix, stable
   numbering).
4. **Join RPC:** add a security-definer Postgres function
   `join_queue(p_entry_id uuid, p_venue_id uuid, p_first_name text, p_party_size int,
   p_email text, p_phone text)` (schema file or migration) that validates `party_size` 1–20,
   the first name (trimmed, non-empty, 1–30 chars) and basic email/phone formats; computes
   `display_name` per MASTER.md §8 **inside a transaction** (count currently-`waiting` entries
   with the same first name, case-insensitive → `(N)` suffix); inserts the `queue_entries` row
   and the `entry_contacts` row (only if email or phone provided); returns nothing. Grant
   execute to anon. This is the ONLY way contact data is ever written (MASTER.md §8, §14.10).
5. **Landing page `/`:** venue name (from DB), one-line pitch, **first-name input (required)**,
   party-size stepper (required, integer 1–20, default 2), optional email input, optional phone
   input, "Join the queue" button (disabled with an explanatory message if `acceptingJoins` is
   false). On join: generate the entry id client-side (`crypto.randomUUID()`), call
   `join_queue` with the entered first name (display name is computed server-side), store the
   id in `localStorage` under `bidline_entry_id`, route to `/waiting`.
6. **Waiting screen `/waiting`:** redirects to `/` if `localStorage` has no active entry.
   Shows the full queue (QueueView) and a "You are #N" summary.
7. `src/components/QueueView.tsx`: initial fetch + Supabase Realtime `postgres_changes`
   subscription on `queue_entries` (safe: no PII columns exist there, §8); renders the ranked
   list — position, **display name**, **party size ("Party of N")**, cash bid in euros **in
   green**, joined-at (HH:MM). Only `status = 'waiting'`. (Credits rendering — grey + clock +
   tooltip — arrives in step 07; Next badges in step 04.)
8. Own-entry highlight via `localStorage` (ring/background + "You" label), only on the device
   that created the entry. Stale/non-waiting ids are cleared silently with redirect to `/`.
9. Loading and empty states ("No one is waiting — be the first!").
10. The client must have **no code path that reads `entry_contacts`** — verify by searching the
    bundle and by checking network responses in devtools.

## Acceptance criteria

- [ ] Two browser sessions land on `/`, join with first names and different party sizes (one
  with an email), and are routed to `/waiting`; both see both entries ranked per §4, updating
  live.
- [ ] Duplicate names disambiguate: two waiting guests named "Anna" appear as `Anna` and
  `Anna (2)`; a third as `Anna (3)`; display names stay stable when others leave; matching is
  case-insensitive ("anna" collides with "Anna").
- [ ] Party sizes are visible in the queue; **no contact data appears anywhere** in the
  client — network tab, realtime payloads, bundle.
- [ ] Invalid party size (0, 21, non-integer) or an empty/over-long first name is rejected
  with a message.
- [ ] Visiting `/waiting` without an entry redirects to `/`.
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Bidding (step 03), next lock & accept/reject (step 04), admin (step 05), email/SMS
  notifications (step 06), wait credits (step 07), tables (step 08).

## Deviation from plan in production

Recorded after execution (source: the step-02 execution session). The plan above is unchanged.

- `supabase/step-02-join-queue.sql` also adds `queue_entries` to the Supabase Realtime publication — required for the live-queue subscription in deliverable 7; the plan did not mention the publication change.
- Cross-reference (introduced in step 04, see that step's notes): joins no longer call `join_queue` browser-direct as described in deliverable 5 — they go through `POST /api/join`, which calls the RPC server-side and then runs the lock refresh in-process.
