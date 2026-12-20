# Step 09 — Hardening & polish

**Goal:** A production-readiness pass so Bidline can survive a real single-venue pilot,
with special attention to privacy (contact data) and the advisory-timer guarantee.

**Depends on:** Step 08 (all features implemented).

## Deliverables

1. **Security:** move all privileged writes behind Postgres RPCs with server-side validation —
   `join_queue` (exists), `increment_bid` (amount within venue increments or
   `0 < amount ≤ 10000`), `leave_queue`, `accept_spot`, `reject_spot`. RLS: anon role gets
   `select` on `venues`/`tables`/`queue_entries` (no PII columns exist there) and `execute` on
   the RPCs only — no direct table `insert`/`update`. `entry_contacts` and
   `notification_outbox`: **no anon access at all**; admin reads via service-role server routes
   verified with `ADMIN_KEY`. Refresh/assign routes protected by `CRON_SECRET` + server-only
   invocation. Basic rate-limiting on join/bid RPCs.
2. **Privacy verification:** automated checks that no client-reachable query, RPC return value
   or realtime payload ever includes contact data; purge paths (entry close → delete
   `entry_contacts` + outbox rows) covered by tests on every close path (seated, left,
   rejected, removed, reset); admin sees masked values only until click-to-reveal.
3. **Edge cases:**
   - Double-join prevention (active `localStorage` id still `waiting` → show it, don't rejoin).
   - Venue pauses joins mid-session → join button disables live.
   - Admin seats/removes your entry → you see "You're no longer in the queue", local state
     clears, redirect to `/`.
   - Locked entry leaves/rejects/is skipped → handover or table re-assignment happens exactly
     once.
   - Notification permission denied/unavailable → in-app banner only, no errors.
   - **Advisory timer guarantee:** assert there is no code path that automatically changes an
     entry's status based on elapsed time — the response window never triggers automatic
     action (MASTER.md §7).
   - Mode switch with an active queue (locks released, tables reset, guests informed).
4. **UX pass:** mobile-first styling (tooltips, party-size stepper, accept/reject panel, admin
   tables); loading, empty and error states on every view; error toasts on failed actions.
5. **README.md** at repo root: full setup from scratch (local Supabase or cloud, env vars,
   schema, seed, run, test) plus a "running a pilot" section (choose mode, set increments,
   enable wait credits, define tables, set message template + advisory window, settle pledges
   at the door, contact purge behavior).
6. Create `docs/ideas.md` capturing deferred work (MASTER.md §12): real SMS/email providers
   (Twilio/Resend) with costs and rate limits; **bid holds / payment preauthorization**
   (anti-troll); automatic no-show enforcement; optimal multi-table assignment; table
   cleaning/bussing states; party-size changes at arrival; multi-venue; analytics.
7. Full verification: `npm test`, `npx tsc --noEmit`, `npm run build` all pass.

## Acceptance criteria

- [ ] `npm run build` succeeds.
- [ ] Direct table writes via the anon key are denied; RPC paths work; `entry_contacts` and
  `notification_outbox` are unreachable by anon.
- [ ] Privacy checks pass: no contact data in any client-reachable payload; purge verified on
  every close path.
- [ ] All flows from steps 02–08 re-verified end-to-end with two browser sessions (join with
  first name + party size + contact, bid, lock + all notification channels, accept/reject,
  admin actions, wait credits with tooltip, tables assignment in both policies).
- [ ] A fresh developer could set up the project using only the README.

## Out of scope

- Everything listed in `docs/ideas.md`.
