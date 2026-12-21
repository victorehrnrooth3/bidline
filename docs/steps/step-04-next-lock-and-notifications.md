# Step 04 — Next lock (simple mode), browser notifications & accept/reject

**Goal:** In simple mode, the first entry to reach #1 is locked in as "next" and can never be
outbid; that guest is notified (in-app + browser) and must accept or reject their spot.
(MASTER.md §3 simple mode, §4, §7.)

**Depends on:** Step 03 (bidding exists — the lock is what stops bids displacing #1).
Tables mode and email/SMS arrive in steps 08 and 06; admin actions in step 05.

## Deliverables

1. **Server-side lock refresh:** a route handler (e.g. `POST /api/refresh-next`) implementing
   the MASTER.md §3 simple-mode rule using shared `src/lib/ranking.ts`: if no `waiting` entry
   is locked and at least one `waiting` entry exists, lock the top-ranked one
   (`locked_next = true`, `locked_at = now`) inside a transaction. Idempotent and
   concurrency-safe (re-check inside the transaction; on conflict, no-op). Simple mode only —
   if `venueMode = 'tables'`, no-op (tables assignment arrives in step 08).
2. **Triggers:** invoke the refresh after every queue mutation (join, bid, leave) and on a
   15–30 s schedule (pg_cron or scheduled Edge Function calling the route with `CRON_SECRET`).
   Structure so admin actions (step 05) wire into the same refresh.
3. **Protection:** server-only invocation from mutation paths + `CRON_SECRET` for the scheduled
   call. State the mechanism in your summary.
4. **Ranking tests:** a locked entry always ranks #1 regardless of others' bids; after the
   locked entry leaves `waiting`, the refresh locks the new top-ranked entry (handover).
5. **Waiting screen:** a distinct "Next" badge on the locked entry. When **your own** entry is
   locked, show a "You're next" panel with **Accept your spot** / **Reject your spot** buttons
   (leave-queue remains available).
6. **Accept:** RPC `accept_spot(entry_id)` sets `accepted_at` — only if the entry is locked and
   `waiting`. **Reject:** RPC sets `status = 'left'`, releases the lock, triggers the refresh
   (handover), clears `localStorage`, routes to `/`.
7. **Leave queue** (from step 03): now also releases the lock and triggers the refresh so the
   next entry is locked immediately.
8. **Browser notifications:** when your own entry transitions to locked (realtime on your row),
   fire exactly once: in-app banner "You're next!" + browser system notification if permission
   was granted. Explicit "Enable notifications" button requests Notification API permission
   (never auto-prompt). Denied/unavailable → banner only.

## Acceptance criteria

- [ ] Guest A joins an empty queue → immediately locked as next: badge + banner (and system
  notification when permission granted; banner only when denied).
- [ ] Guest B bids more than A → A remains #1 locked; B is #2.
- [ ] A taps Accept → `accepted_at` is set (verify in DB); A taps Reject in a second session →
  A is `left`, B becomes locked next and is notified.
- [ ] A leaves the queue while locked → handover locks B exactly once.
- [ ] Two concurrent refreshes never produce two locked entries in simple mode.
- [ ] Notifications fire exactly once per lock acquisition (no duplicates on re-render,
  reconnect or realtime replay).
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Admin UI (step 05) — seating handover is tested via reject/leave and SQL-simulated status
  changes in this step.
- Email/SMS outbox (step 06), wait credits (step 07), tables mode & multi-lock (step 08).

## Deviation from plan in production

Recorded after execution (source: the step-04 execution session; its summary listed these explicitly). The plan above is unchanged.

- **Mutation refactor (user-approved):** guest mutations (join, bid, leave, accept, reject) moved behind same-origin `/api/*` route handlers that call the RPCs server-side and invoke the refresh in-process before responding; reads and realtime stay browser-direct. This changes the client behavior described in steps 02–03.
- The handover refresh is triggered by the routes after the RPC completes, not from inside the Postgres RPC.
- **The 15–30 s scheduled call (deliverable 2) was never wired** — no pg_cron or external scheduler was configured. In production the auto-lock fires only on mutation paths (join/bid/leave/reject/admin actions); the scheduled route exists and is `CRON_SECRET`-protected but unused. Still unconfigured as of step 06.
- `reject_spot` / `leave_queue` also purge the entry's `notification_outbox` rows (the outbox feature itself arrives in step 06; the table exists since step 01).
- Exactly-once in-app/browser notifications are implemented via the notified `locked_at` recorded in `localStorage`.
- Parked for step 09 (pre-existing exposure, unchanged): entry ids are public, so the guest RPCs (`accept_spot`, `reject_spot`, `leave_queue`, `increment_bid`) are callable on any entry id; only the lock write (`lock_next_entry`) is restricted to `service_role`.
- Naming note: the dashboard's "secret key" (`sb_secret_...`) is the renamed legacy service-role key; the env var keeps the name `SUPABASE_SERVICE_ROLE_KEY`.
