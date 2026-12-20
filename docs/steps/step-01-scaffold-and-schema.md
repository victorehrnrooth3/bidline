# Step 01 — Scaffold & schema

**Goal:** A running Next.js + Supabase project with the full Bidline data model (MASTER.md §10)
migrated and seeded, ready for the feature steps.

**Depends on:** nothing. This is the first step.

**Prerequisites (human):** a Supabase backend, chosen by the user:
- **Local (preferred):** Docker Desktop + `npx supabase start` — the agent runs this itself and
  uses the local URL/keys it prints.
- **Cloud:** a free Supabase project; the user supplies URL and anon key.

If `.env.local` with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` does not
exist and no local instance is running, STOP and ask — do not fabricate keys. Everything is
developed locally; hosting is deferred (MASTER.md §9).

## Deliverables

1. Initialize a Next.js app (App Router, TypeScript, Tailwind, `src/` directory, npm) in the
   repo root. If the directory contains anything besides `.git/` and `docs/`, STOP and ask.
2. Install dependencies: `@supabase/supabase-js`, `@supabase/ssr`, `zod`; dev: `vitest`.
3. Create `.env.local.example` listing `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `ADMIN_KEY`, `CRON_SECRET` (used from step 04),
   `NOTIFICATION_SENDER` (used from step 06, default `log`). Ensure `.env.local` is gitignored.
4. Create `supabase/schema.sql` implementing MASTER.md §10 **exactly**: `venues`, `tables`,
   `queue_entries` (incl. `first_name`/`display_name`, `party_size`, `locked_next`/`locked_at`,
   `accepted_at`, `assigned_table_id`, 4-value status check), `entry_contacts`,
   `notification_outbox`.
   **No** one-lock-per-venue unique index (multi-lock in tables mode; simple-mode single lock
   is app-level).
5. Apply the schema and seed: venue `Demo Bistro` with the §11 defaults (simple mode), plus
   four tables — `Window` (cap 2, free), `Patio` (cap 4, free), `Main` (cap 6, free),
   `Bar` (cap 2, occupied).
6. Basic access rules: anon role may `select` `venues`, `tables`, `queue_entries` (these contain
   no PII) and `insert` `queue_entries`; **no** anon access to `entry_contacts` or
   `notification_outbox` (tightening to RPC-only writes is step 09).
7. Create `src/lib/types.ts`: `VenueConfig` (extended, §10), `Venue`, `QueueEntry`, `Table`,
   `EntryContact`, `OutboxMessage`, `RankedEntry`.
8. Create `src/lib/supabase.ts`: browser + server client helpers (`@supabase/ssr`), plus a
   service-role server client (server-only, for admin routes from step 05).
9. Replace the home page with a minimal placeholder landing page ("Bidline — <venue name>")
   reading the venue name from the DB. No other UI.
10. Add an `npm test` script (vitest) with one trivial passing test.

## Acceptance criteria

- [ ] `npm run dev` starts with no errors; the page shows the venue name from Supabase.
- [ ] `supabase/schema.sql` matches MASTER.md §10 table-for-table, column-for-column.
- [ ] Seed query returns `Demo Bistro` with default config and the four tables.
- [ ] Anon key can read `queue_entries` but gets nothing from `entry_contacts`.
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- All queue UI, bidding, locks, notifications, admin, seating (steps 02–08).
