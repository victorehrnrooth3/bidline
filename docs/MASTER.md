# Bidline — Master Document

> **Status:** Plan v0.4 — steps 01–07 executed and verified (local dev + cloud Supabase project); steps 08–09 remain. Deviations from this plan are recorded inline below and in each step file's "Deviation from plan in production" section.
> **How development works:** the effort is split into discrete steps (`docs/steps/`).
> To execute a step, feed the agent **this file + the step file + the word `execute`**.
> The agent reads both, implements exactly the step's deliverables, verifies its acceptance
> criteria, reports, and stops. See §13.

---

## 1. Vision

Bidline is a lightweight queue-management web app for restaurants, bars and venues — think
Waitwhile — with one twist: **guests can bid money to move up the queue**.

A guest lands on a landing page, enters their **first name** and **party size** (and optionally
an email/phone for notifications), joins the queue, and is taken to a **waiting screen** showing
the full queue — first names only, duplicates disambiguated — with each party's bid and
joined-at time. They can bid €1, €2 or €5 at a time to move up.

Fairness protections:

- **The "next" lock:** once a party is locked in as "next", no bid or wait credit can displace
  them, and they are **notified** (in-app, browser, and optionally email/SMS). They must
  **accept or reject** their spot. In the simple queue mode, whoever reaches #1 is locked
  automatically; in table mode, locks happen when a table frees up or the admin locks manually.
- **Wait credits:** long-waiting guests accrue "money equivalents" (grey, clock icon) that count
  toward their position, so patient guests aren't permanently outbid. Cash bids are green.
- **Table-aware seating (tables mode):** the admin flags tables as free; the system
  auto-assigns the best-fit party using **need-tier** logic (§5), so a free 4-top doesn't get
  wasted on a flexible 2-person party while a 3-person party waits.

The venue admin configures everything: bid increments, wait credits, venue mode, seating
policy, notification message + advisory response window, and manages the queue (seat, skip,
remove, manual lock, tables).

## 2. Core concepts

| Concept | Definition |
|---|---|
| **Venue** | A restaurant/bar using Bidline. One active queue, one config object, optionally tables. |
| **Queue entry** | One party in the queue: first name, display name, party size, cash bid, joined-at, status, lock fields. |
| **First name** | Required at join. The only personal data shown publicly — by design (§8). |
| **Display name** | First name + `(N)` suffix when duplicates are waiting, e.g. `Anna (2)`. Shown in the queue (§8). |
| **Party size** | Number of people in the party (1–20). Required at join. Used ONLY for table fit — never for ranking. Shown publicly as "Party of N" (not PII). |
| **Cash bid** | Money pledged, integer cents. Shown in **green**. |
| **Wait credits** | Money-equivalent credit accrued by waiting (§6). Shown in **grey** with a clock icon. |
| **Effective bid** | `cash + wait credits`. Ranking key for non-locked entries. |
| **Joined-at** | UTC join timestamp. Tie-breaker and basis for wait credits. Shown per row (HH:MM). |
| **Lock ("next")** | A party pinned as next: `locked_next=true`, `locked_at`. Cannot be outbid. Simple mode: exactly one. Tables mode: multiple (one per assigned table). |
| **Table** | Admin-defined physical table: label, capacity, status (`free`/`reserved`/`occupied`). Tables mode only. |
| **Need tier** | The smallest table class (capacity) that can seat a party — derived from the venue's table inventory (§5). |
| **Contact info** | Optional email/phone, stored in a separate `entry_contacts` table, never public (§8). |
| **Notification outbox** | Table + sender abstraction for email/SMS next-notifications (§7). |

## 3. Venue modes (normative)

`venueMode` is per-venue config: `'simple'` (default) or `'tables'`.

- **Simple mode:** no tables. Exactly **one** lock at a time. Whenever no waiting entry is
  locked and waiting entries exist, the top-ranked entry is locked automatically (the "hit #1 →
  locked" rule). Admin seats parties manually.
  - **Deviation from plan in production:** the auto-lock refresh runs on queue mutations only (join/bid/leave/reject/admin actions) — the 15–30 s scheduled backstop (step 04) was never configured, so the "whenever" rule is enforced at mutation time, not continuously. Still unconfigured as of step 06. Details: `docs/steps/step-04-next-lock-and-notifications.md`.
- **Tables mode:** admin manages tables (§5). **No auto-lock on rank.** Locks are created only
  by (a) a table-free event triggering auto-assignment, or (b) admin manual lock. Multiple
  concurrent locks allowed — each locked entry has an assigned table (`reserved`).
- **Lock release (both modes):** when an entry leaves `waiting` status (`seated`, `left`,
  `removed`), its lock is released. Simple mode → the refresh immediately locks the new
  top-ranked entry. Tables mode → the freed table returns to `free` and triggers a new
  assignment run.
- **Mode switch:** switching `venueMode` releases all locks, clears table assignments and
  resets all tables to `free` (admin confirms in a dialog). Proposed default — flag if unwanted.
  - **Deviation from plan in production:** not implemented — deferred to step 08 (per step 05's "storing the config now is enough"). Saving the config releases no locks, clears no assignments, resets no tables and triggers no refresh; switching `tables` → `simple` leaves entries unlocked until the next queue mutation. Open for step 08: whether the refresh fires immediately at switch time or on the next tick. Details: `docs/steps/step-05-admin-panel.md`.
- The lock is only ever set **server-side** via the lock-refresh/assignment routines, never from
  client code.

## 4. Ranking logic (normative)

The queue is ordered by:

1. **Locked entries first**, ordered by `locked_at` ascending (earliest locked = first served).
2. **Effective bid, descending.**
3. **Joined-at, ascending** — breaks ties.

For non-locked entries `a`, `b`: `a` above `b` iff `effective(a) > effective(b)`, or equal
effective and `joinedAt(a) < joinedAt(b)`.

```ts
rankEntries(entries: QueueEntry[], config: VenueConfig, now: Date): RankedEntry[]
```

- Pure function in `src/lib/ranking.ts`: no side effects, no DB calls, `now` injected.
- All money math in integer cents. Vitest tests mandatory in every step that touches it.
- Lock acquisition/release rules per mode are in §3; the refresh routine reuses this module.

### Worked example (simple mode)

Config: waiter enabled, grace 20 min, 50 cents per 10 min, cap 300 cents. `now = 12:40`.
Guest B2 reached #1 earlier and was locked at 12:05.

| Name | Party | Cash | Joined | Credits | Effective | Locked | Position |
|---|---|---|---|---|---|---|---|
| Anna | 2 | €5.00 | 11:50 | €1.50 | €6.50 | 🔒 next (12:05) | 1 |
| Marco | 4 | €7.00 | 12:30 | €0.00 | €7.00 | — | 2 |
| Anna (2) | 3 | €6.00 | 12:10 | €0.50 | €6.50 | — | 3 |
| Sofia | 2 | €5.00 | 12:00 | €1.00 | €6.00 | — | 4 |

Marco has the highest effective bid but stays #2 — Anna is locked.

## 5. Table seating & need-tier fit (normative — tables mode)

**Tables.** Admin-defined: label, capacity, status (`free` / `reserved` / `occupied`),
`freed_at`. **Table classes** = the distinct capacities of the venue's tables (e.g. `{2, 4, 6}`).

**Eligibility.** A party is eligible for a table of capacity `C` iff `party_size ≤ C`.
A party's **need tier** = the smallest table class `≥ party_size` (e.g. with classes `{2,4}`:
2-person → tier 2; 3-person → tier 4; 4-person → tier 4). If no class fits (party of 8, max
table 6), the party can never be auto-seated — admin sees an "unseatable party" warning.
Note: "a 3-person party needs a 4-top by default" falls out of the venue's inventory
automatically — no extra config. If the venue later adds 3-tops, tiers recompute.

**Assignment trigger.** When an admin marks a table `free` (`freed_at = now`), an assignment
run processes all free tables **greedily, oldest `freed_at` first**, re-computing candidates
after each assignment.

**Selection policy** (`seatPolicy`, admin toggle) for a free table of capacity `C`:
- Candidates = waiting, unlocked, eligible entries.
- **`rankFirst`:** the highest-ranked candidate wins (§4 non-locked ordering) — **eligibility
  checks only**. If the top-ranked party overall doesn't fit this table, the table goes to the
  highest-ranked party that DOES fit; a table is never held empty waiting for a specific party.
- **`bestFit` (default):** the candidate with the **highest need tier** wins (most-constrained
  party first — scarce large tables are not wasted on flexible small parties); **ties broken by
  queue rank**.

**Winner:** locked (`locked_next=true`, `locked_at=now`), `assigned_table_id` set, table →
`reserved`, notifications sent (§7). The party then accepts/rejects (§7); admin marks them
`seated` → table `occupied`; admin later marks the table `free` again → next assignment run.

**Normative examples (must become unit tests):**
- **Example A** — classes `{2,4}`; a 4-top frees; waiting: 2p@pos1, 2p@pos2, 3p@pos3.
  `bestFit`: tiers 2, 2, 4 → **3p@pos3 wins**. `rankFirst`: 2p@pos1 wins.
- **Example B** — classes `{2,4}`; a 4-top frees; waiting: 3p@pos1, 4p@pos2.
  Both tier 4 (same table structure) → rank decides → **3p@pos1 wins** under `bestFit`.
  (Wasted-seats alone would wrongly favor the 4-person party.)

**Known limitation:** greedy oldest-first assignment can be suboptimal with several free tables
and mixed party sizes. Optimal assignment is deferred (§12).

## 6. Wait credits ("super waiter" logic)

Admin-editable config: `waiterEnabled` (default false), `gracePeriodMinutes` (20),
`creditIntervalMinutes` (10), `creditAmountCents` (50), `maxCreditsCents` (300, null = uncapped).

```
waitedMinutes    = floor((now - joinedAt) / 60000)
billableMinutes  = max(0, waitedMinutes - gracePeriodMinutes)
credits          = min( floor(billableMinutes / creditIntervalMinutes) * creditAmountCents,
                        maxCreditsCents ?? infinity )
if !waiterEnabled: credits = 0
```

**Visual cue (normative):** cash portion **green**; credits portion **grey** with a small
**clock icon**, shown when credits > 0. **No permanent legend** — breakdown via **tooltip** on
the amount: hover on PC; on mobile tap opens, tapping elsewhere dismisses. Own entry always
shows the full breakdown inline. Every row shows joined-at (HH:MM) and party size.

**Edge cases:** config changes apply retroactively; leaving and rejoining loses credits; clients
re-run ranking every 30 s so positions drift live; credits affect ranking everywhere, including
seating assignment in tables mode; a locked entry never loses its lock to credits.

## 7. Roles, pages & notifications

### Pages

- `/` — **landing page.** Venue name, one-line pitch, **first-name input (required)**,
  **party-size stepper (required, 1–20, default 2)**, **optional email**, **optional phone**,
  "Join the queue" button (disabled with a message if `acceptingJoins` is false). Joining routes
  to `/waiting`.
- `/waiting` — **waiting screen.** Full live queue (position, display name, party size, bid,
  joined-at, Next badges), "You are #N", bid buttons, leave button, "Enable notifications" button.
  When **your own entry is locked**: a "You're next" panel showing the assigned table label
  (tables mode), your accepted state, and **Accept your spot** / **Reject your spot** buttons.
  - **Accept** → sets `accepted_at` (admin sees "accepted"). Does not stop any clock.
  - **Reject** → status `left`, lock released, handover runs, routed back to `/`.
  - **Leave queue** (always available) → status `left`, same release/handover.
  Requires an active entry in `localStorage`; otherwise redirect to `/`.
- `/admin` — **admin page** (admin key, server-verified). Config editing (§11); queue overview
  with per-locked-entry **elapsed "next for X min"** (live) and an **over-window highlight**
  when elapsed exceeds `responseWindowMinutes`; accepted indicator; **masked contact with
  click-to-reveal**; actions: **mark seated**, **remove entry**, **skip next**, **manual lock**,
  **reset queue**; tables management (tables mode); notification outbox view.

### Notifications

- **Trigger:** an entry becomes locked. Fires **exactly once** per lock acquisition.
- **Channels:** (1) in-app banner "You're next!" — always; (2) browser system notification if
  permission granted via the explicit button (never auto-prompted); (3) **email and/or SMS via
  the notification outbox** if the guest left contact info (§8).
- **Message:** venue config `nextMessageTemplate` with a `{{minutes}}` placeholder. Default:
  `"You're next! Make your way over in the next {{minutes}} minutes to keep your place."`
  If `responseWindowMinutes` is null (admin chose **no timing requirement**), the default
  becomes `"You're next! Please make your way over to keep your place."` and `{{minutes}}`
  renders empty in custom templates.
- **Advisory timer (normative):** `responseWindowMinutes` (default 10) is **advisory only**.
  The admin sees elapsed time since `locked_at` and an over-window highlight; **nothing
  automatic happens** — the host decides when to skip/remove. (Automatic no-show enforcement is
  deferred, §12.) Consequently the default message's "to keep your place" is a venue promise
  enforced by the host, not the software — admins can reword the template.
- **Outbox (v1):** table `notification_outbox` + a `NotificationSender` interface. Default
  implementation is **LogSender**: messages are rendered, recorded as `sent` and logged
  server-side — no real provider, no cost, fully local. Real providers (Twilio/Resend) are
  deferred (§12) and plug in via env config without schema changes.

## 8. Names & privacy (normative)

- **First names are public by design.** Guests enter a first name at join and it appears in the
  queue. This is the only personal data displayed publicly. Never collect last names or other
  identifiers.
- **Display-name disambiguation (normative):** computed server-side in the `join_queue` RPC
  inside a transaction: `display_name` = the entered first name, or `"<Name> (N)"` where N =
  (number of currently-`waiting` entries with the same first name, case-insensitive) + 1.
  First "Anna" → `Anna`; second waiting "Anna" → `Anna (2)`; third → `Anna (3)`. Display names
  are **stable** — they never renumber when other entries leave. Validation: trimmed, non-empty,
  1–30 characters.
- The public queue view shows ONLY: position, display name, party size, effective bid (split
  cash/credits), joined-at, Next badge. Never contact info, accepted status, or other parties'
  table assignments.
- **Contact info lives in a separate `entry_contacts` table** (not on `queue_entries`), with
  **no anon/access-role reads** — so realtime payloads and public queries structurally cannot
  leak it. Joining writes contact via a security-definer RPC; the client never reads it back.
- Admin sees contact **masked** (email `j•••@domain.tld`, phone `+•• ••• •• 45`) with a
  click-to-reveal that fetches the full value server-side (service role, never in the client
  bundle).
- **Purge on close:** when an entry leaves `waiting` (`seated`/`left`/`removed`), its
  `entry_contacts` row and its `notification_outbox` rows are deleted. Every mutation path must
  do this.
- Own-entry highlight is local-only (`localStorage`), never exposed to other guests.

## 9. Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js (App Router) + TypeScript (strict) + Tailwind CSS |
| Backend / DB | Supabase (Postgres + Realtime + RPC/security-definer functions) |
| Realtime | Supabase Realtime `postgres_changes` on `queue_entries` (contains no PII, §8) |
| Tests | Vitest (ranking, seating, credits, notifications) |
| Package manager | npm |

**Development phase (current): local first.** Develop and test locally — local Supabase
(`npx supabase start`, Docker Desktop) or a free cloud project, per step 01. **Hosting is
explicitly deferred** until after the final step. No step may assume a deployed environment or
paid external service (the log-only notification sender keeps email/SMS testable for free).

## 10. Data model

```sql
venues (
  id uuid pk default gen_random_uuid(),
  name text not null,
  config jsonb not null,               -- VenueConfig, below
  created_at timestamptz not null default now()
)

tables (
  id uuid pk default gen_random_uuid(),
  venue_id uuid not null references venues(id) on delete cascade,
  label text not null,
  capacity integer not null check (capacity > 0),
  status text not null default 'free' check (status in ('free','reserved','occupied')),
  freed_at timestamptz,
  created_at timestamptz not null default now()
)

queue_entries (
  id uuid pk default gen_random_uuid(),
  venue_id uuid not null references venues(id) on delete cascade,
  first_name text not null,
  display_name text not null,
  party_size integer not null check (party_size between 1 and 20),
  cash_bid_cents integer not null default 0 check (cash_bid_cents >= 0),
  joined_at timestamptz not null default now(),
  status text not null default 'waiting'
    check (status in ('waiting','seated','left','removed')),
  locked_next boolean not null default false,
  locked_at timestamptz,
  accepted_at timestamptz,
  assigned_table_id uuid references tables(id)
)
-- status meanings: 'left' = guest leave/reject (voluntary);
-- 'removed' = admin remove/skip/reset (involuntary). No automatic no-show status in v1.

entry_contacts (                     -- PII: isolated, no anon reads (§8)
  entry_id uuid pk references queue_entries(id) on delete cascade,
  email text,
  phone text
)

notification_outbox (
  id uuid pk default gen_random_uuid(),
  venue_id uuid not null references venues(id) on delete cascade,
  entry_id uuid references queue_entries(id) on delete cascade,
  channel text not null check (channel in ('email','sms')),
  recipient text not null,           -- purged with the entry (§8)
  rendered_text text not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  created_at timestamptz not null default now(),
  sent_at timestamptz
)
```

`VenueConfig` (in `venues.config`):

```ts
{
  bidIncrementsCents: number[]            // e.g. [100, 200, 500]
  waiterEnabled: boolean
  gracePeriodMinutes: number
  creditIntervalMinutes: number
  creditAmountCents: number
  maxCreditsCents: number | null
  acceptingJoins: boolean
  venueMode: 'simple' | 'tables'          // default 'simple'
  seatPolicy: 'rankFirst' | 'bestFit'     // tables mode; default 'bestFit'
  responseWindowMinutes: number | null    // advisory; default 10; null = no timing requirement
  nextMessageTemplate: string             // default per §7, with {{minutes}} placeholder
}
```

Wait credits are computed, never stored. Locks ARE stored (historical fact). The old
one-lock-per-venue unique index is **removed** — tables mode allows multiple locks; simple-mode
single-lock is enforced app-level inside the refresh transaction.

## 11. Admin-configurable parameters

| Param | Default | Notes |
|---|---|---|
| `bidIncrementsCents` | `[100, 200, 500]` | Shown as bid buttons |
| `waiterEnabled` etc. | disabled; 20 / 10 / 50 / 300 | §6 |
| `acceptingJoins` | `true` | Pause new joins |
| `venueMode` | `'simple'` | §3; switching resets locks/tables |
| `seatPolicy` | `'bestFit'` | §5; `'rankFirst'` = eligibility checks only |
| `responseWindowMinutes` | `10` | Advisory only; null = no timing requirement |
| `nextMessageTemplate` | §7 default | `{{minutes}}` placeholder |
| Tables (label, capacity) | seeded demo set | Tables mode; admin CRUD |

## 12. Payments & deferred work

- **Phase 1 (current):** bids are *pledges*, settled at the venue ("you bid €5 — pay when
  seated"). No payment processing in any current step.
- **DEFERRED — bid holds (implement later, requires payments integration):** the anti-trolling
  problem — a guest bids a large amount, reaches #1, then leaves/rejects before being seated.
  Future solution: payment **preauthorization** at bid time (e.g. Stripe): hold funds when
  bidding, **capture** when seated, **void** on leave/reject; admin-removed/skipped parties
  forfeit the pledge per venue policy. This makes pledges enforceable and removes the
  bid-and-run incentive. Explicitly **not** in the current steps — do not implement early.
- Also deferred (parked in `docs/ideas.md` at step 09): real SMS/email providers (Twilio,
  Resend) with cost/rate-limit handling; automatic no-show enforcement (making the advisory
  timer automatic); optimal (non-greedy) multi-table assignment; table cleaning/bussing states;
  party-size changes at arrival; multi-venue; analytics.

## 13. Documentation map & how to execute

```
docs/
  MASTER.md                         ← this file
  steps/
    step-01-scaffold-and-schema.md
    step-02-landing-join-and-waiting-page.md
    step-03-bidding.md
    step-04-next-lock-and-notifications.md
    step-05-admin-panel.md
    step-06-notification-outbox.md
    step-07-waiter-credits.md
    step-08-tables-mode.md
    step-09-hardening-and-polish.md
```

To execute a step: send the agent **MASTER.md + the step file + `execute`**. The agent must:
read both files, confirm the "Depends on" items exist, implement exactly the deliverables (no
more, no less), run the acceptance criteria, report results and deviations, and stop.

> **Deviation from plan in production:** for steps 01–06 the agent reported results and deviations in chat and commit messages; they were persisted to the docs only retroactively (2026-12-21) — each step file now ends with a "Deviation from plan in production" section.

Every step file follows this template: **Goal** / **Depends on** / **Deliverables** /
**Acceptance criteria** / **Out of scope**.

## 14. Global conventions (apply to every step)

1. TypeScript strict mode; no `any`, no `@ts-ignore` without a justifying comment.
2. All money as integer cents (`*_cents`); format to euros only at render time.
3. All timestamps ISO 8601 UTC; display local time at render time.
4. Ranking logic ONLY in `src/lib/ranking.ts`; seating/need-tier logic ONLY in
   `src/lib/seating.ts`; notification rendering/masking ONLY in `src/lib/notifications.ts`;
   name validation/display-name logic ONLY in `src/lib/names.ts` — all pure functions +
   Vitest tests.
5. Components in `src/components/`, pages in `src/app/`, lib code in `src/lib/`.
6. Do not add features beyond the step's deliverables. Park ideas in `docs/ideas.md`.
7. After each step: `npm run dev` runs, `npm test` passes, `npx tsc --noEmit` passes; the agent
   summarizes changes + deviations.
8. Supabase JS client in app code; raw SQL only in schema/migration files.
9. Locks (`locked_next`) are only ever set server-side via refresh/assignment paths.
10. Contact data is written only via security-definer RPCs, read only via service-role server
    routes (admin), and purged on every entry-close path. No client ever reads contact data.
11. Status transitions happen only via server paths (RPCs / admin routes), never direct client
    table updates.
