-- Step 02, deliverable 4: the join_queue security-definer RPC
-- (MASTER.md §8, §14.10) — plus the Realtime publication entry that the
-- /waiting screen's postgres_changes subscription needs (deliverable 7,
-- MASTER.md §9).
--
-- Apply in the Supabase Dashboard SQL editor (same way schema.sql/seed.sql
-- were applied in step 01), or `npx supabase db push` when the CLI is linked.
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- join_queue — the ONLY way into the queue and the ONLY writer of contact
-- data. Validates input, computes the display name inside this transaction
-- (MASTER.md §8), inserts the queue_entries row and (only when email/phone
-- was provided) the entry_contacts row. Returns nothing.
-- ---------------------------------------------------------------------------

create or replace function public.join_queue(
  p_entry_id uuid,
  p_venue_id uuid,
  p_first_name text,
  p_party_size integer,
  p_email text default null,
  p_phone text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_venue_id uuid;
  v_name text;
  v_email text;
  v_phone text;
  v_duplicates integer;
  v_display_name text;
begin
  -- Lock the venue row: validates the venue exists and serializes joins per
  -- venue, so two concurrent same-name joins cannot compute the same
  -- display name.
  select v.id into v_venue_id
  from public.venues v
  where v.id = p_venue_id
  for update;

  if not found then
    raise exception 'Unknown venue.' using errcode = 'P0002';
  end if;

  -- Party size: whole number 1–20 (MASTER.md §2).
  if p_party_size is null or p_party_size < 1 or p_party_size > 20 then
    raise exception 'Party size must be a whole number between 1 and 20.'
      using errcode = 'P0001';
  end if;

  -- First name: trimmed, non-empty, 1–30 characters (MASTER.md §8).
  v_name := btrim(p_first_name);
  if v_name is null or v_name = '' then
    raise exception 'Please enter your first name.' using errcode = 'P0001';
  end if;
  if char_length(v_name) > 30 then
    raise exception 'First name must be 30 characters or fewer.'
      using errcode = 'P0001';
  end if;

  -- Optional contact info: basic format checks; empty input → null.
  v_email := nullif(btrim(coalesce(p_email, '')), '');
  if v_email is not null
     and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'That email address does not look valid.'
      using errcode = 'P0001';
  end if;

  v_phone := nullif(btrim(coalesce(p_phone, '')), '');
  if v_phone is not null
     and v_phone !~ '^\+?[0-9][0-9 .()-]{4,19}$' then
    raise exception 'That phone number does not look valid.'
      using errcode = 'P0001';
  end if;

  -- Display-name disambiguation (MASTER.md §8): count currently-waiting
  -- entries with the same first name, case-insensitive → "(N)" suffix with
  -- N = count + 1. Computed here, inside the transaction; stable — it never
  -- renumbers when other entries leave.
  select count(*) into v_duplicates
  from public.queue_entries qe
  where qe.venue_id = p_venue_id
    and qe.status = 'waiting'
    and lower(qe.first_name) = lower(v_name);

  if v_duplicates = 0 then
    v_display_name := v_name;
  else
    v_display_name := v_name || ' (' || (v_duplicates + 1)::text || ')';
  end if;

  insert into public.queue_entries (
    id, venue_id, first_name, display_name, party_size
  ) values (
    p_entry_id, p_venue_id, v_name, v_display_name, p_party_size
  );

  -- Contact info is written only here, via this security-definer function
  -- (MASTER.md §8, §14.10). No client ever reads it back; it is purged when
  -- the entry leaves 'waiting' (purge paths arrive with the steps that
  -- introduce them).
  if v_email is not null or v_phone is not null then
    insert into public.entry_contacts (entry_id, email, phone)
    values (p_entry_id, v_email, v_phone);
  end if;
end;
$$;

-- Lock down execution: no PUBLIC execute, anon only (the browser role).
revoke all on function public.join_queue(uuid, uuid, text, integer, text, text) from public;
grant execute on function public.join_queue(uuid, uuid, text, integer, text, text) to anon;

-- ---------------------------------------------------------------------------
-- Realtime: the /waiting screen subscribes to postgres_changes on
-- queue_entries (MASTER.md §9). The table must be a member of the
-- supabase_realtime publication for events to be broadcast.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'queue_entries'
  ) then
    execute 'alter publication supabase_realtime add table public.queue_entries';
  end if;
end;
$$;

-- Ask PostgREST to reload its schema cache so the new RPC is callable
-- immediately (Supabase usually does this automatically via DDL triggers).
notify pgrst, 'reload schema';
