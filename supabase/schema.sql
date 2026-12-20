-- Bidline schema — implements docs/MASTER.md §10 exactly (step 01, deliverable 4),
-- plus the basic access rules of step 01 deliverable 6.
--
-- Apply with the Supabase SQL editor, or `npx supabase db push` when linked.
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- Tables (MASTER.md §10)
-- ---------------------------------------------------------------------------

create table if not exists public.venues (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  config jsonb not null,               -- VenueConfig, see src/lib/types.ts
  created_at timestamptz not null default now()
);

create table if not exists public.tables (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  label text not null,
  capacity integer not null check (capacity > 0),
  status text not null default 'free' check (status in ('free','reserved','occupied')),
  freed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.queue_entries (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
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
  assigned_table_id uuid references public.tables(id)
);
-- status meanings: 'left' = guest leave/reject (voluntary);
-- 'removed' = admin remove/skip/reset (involuntary). No automatic no-show status in v1.

create table if not exists public.entry_contacts (
  -- PII: isolated, no anon reads (MASTER.md §8)
  entry_id uuid primary key references public.queue_entries(id) on delete cascade,
  email text,
  phone text
);

create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  entry_id uuid references public.queue_entries(id) on delete cascade,
  channel text not null check (channel in ('email','sms')),
  recipient text not null,           -- purged with the entry (§8)
  rendered_text text not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

-- NOTE: deliberately NO one-lock-per-venue unique index on queue_entries
-- (MASTER.md §10): tables mode allows multiple concurrent locks; simple-mode
-- single lock is enforced app-level inside the refresh transaction (step 04).

-- ---------------------------------------------------------------------------
-- Access rules (step 01, deliverable 6)
-- anon may SELECT venues, tables, queue_entries (no PII) and INSERT
-- queue_entries. NO anon access to entry_contacts or notification_outbox.
-- (Tightening to RPC-only writes is step 09.)
-- ---------------------------------------------------------------------------

alter table public.venues enable row level security;
alter table public.tables enable row level security;
alter table public.queue_entries enable row level security;
alter table public.entry_contacts enable row level security;
alter table public.notification_outbox enable row level security;

drop policy if exists "anon read venues" on public.venues;
create policy "anon read venues"
  on public.venues for select to anon using (true);

drop policy if exists "anon read tables" on public.tables;
create policy "anon read tables"
  on public.tables for select to anon using (true);

drop policy if exists "anon read queue_entries" on public.queue_entries;
create policy "anon read queue_entries"
  on public.queue_entries for select to anon using (true);

drop policy if exists "anon insert queue_entries" on public.queue_entries;
create policy "anon insert queue_entries"
  on public.queue_entries for insert to anon with check (true);

-- entry_contacts and notification_outbox: RLS enabled with NO policies,
-- so every anon/authenticated access is denied at the row level.

-- Table-level privileges (second layer, independent of RLS):
grant select on public.venues, public.tables, public.queue_entries to anon;
grant insert on public.queue_entries to anon;
revoke all on public.entry_contacts, public.notification_outbox from anon;
