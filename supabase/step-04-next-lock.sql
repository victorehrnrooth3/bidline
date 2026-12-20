-- Step 04, deliverables 1 + 3 + 6 + 7: the next-lock mechanics.
--
--   - lock_next_entry(p_venue_id, p_entry_id): the transactional lock write
--     used by the server-side refresh (src/lib/refresh-next.ts). Re-checks
--     inside the transaction and serializes concurrent refreshes on the
--     venue row, so two concurrent refreshes can never produce two locked
--     entries in simple mode (step 04 acceptance criteria). Granted to
--     service_role ONLY — never to anon — so a browser cannot call it
--     directly and lock itself out of turn (deliverable 3 protection).
--   - accept_spot(p_entry_id): sets accepted_at, only for the locked,
--     waiting entry (deliverable 6). Granted to anon (guest RPC).
--   - reject_spot(p_entry_id): status = 'left' + lock release + contact /
--     outbox purge (deliverable 6, MASTER.md §8). The handover refresh is
--     triggered server-side by the /api/reject route right after this RPC.
--   - leave_queue(p_entry_id): re-created to also release the lock fields
--     (deliverable 7); the /api/leave route triggers the handover refresh.
--
-- Apply in the Supabase Dashboard SQL editor (the same way schema.sql,
-- seed.sql, step-02-join-queue.sql and step-03-bidding.sql were applied),
-- or `npx supabase db push` when the CLI is linked.
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- lock_next_entry — the ONLY writer of locked_next = true.
--
-- Runs as one transaction:
--   1. Lock the venue row FOR UPDATE — concurrent refreshes for the same
--      venue serialize here (same pattern join_queue uses for display
--      names), which is what makes the refresh concurrency-safe.
--   2. Re-check the venue mode: 'tables' → no-op (assignment arrives in
--      step 08). NULL/missing mode counts as 'simple' (MASTER.md §3 default).
--   3. Re-check that no waiting entry is already locked → no-op (idempotent;
--      on conflict the losing refresh does nothing).
--   4. Re-check the candidate is still waiting, then set the lock.
--
-- Returns true iff this call acquired the lock.
-- ---------------------------------------------------------------------------

create or replace function public.lock_next_entry(
  p_venue_id uuid,
  p_entry_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mode text;
  v_updated integer;
begin
  -- 1. Serialize per venue + validate the venue exists.
  select v.config ->> 'venueMode' into v_mode
  from public.venues v
  where v.id = p_venue_id
  for update;

  if not found then
    raise exception 'Unknown venue.' using errcode = 'P0002';
  end if;

  -- 2. Simple mode only (MASTER.md §3); tables mode is step 08.
  if v_mode = 'tables' then
    return false;
  end if;

  -- 3. Re-check inside the transaction: a lock already exists → no-op.
  if exists (
    select 1
    from public.queue_entries qe
    where qe.venue_id = p_venue_id
      and qe.status = 'waiting'
      and qe.locked_next
  ) then
    return false;
  end if;

  -- 4. Re-check the candidate is still waiting, then lock it.
  update public.queue_entries as qe
  set locked_next = true,
      locked_at = now()
  where qe.id = p_entry_id
    and qe.venue_id = p_venue_id
    and qe.status = 'waiting'
    and not qe.locked_next;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

-- Server-only write path (step 04, deliverable 3): the refresh module
-- (src/lib/refresh-next.ts) calls this with the service-role key. Never
-- grant execute to anon/authenticated — a browser must not be able to
-- lock an arbitrary entry.
revoke all on function public.lock_next_entry(uuid, uuid) from public;
revoke all on function public.lock_next_entry(uuid, uuid) from anon, authenticated;
grant execute on function public.lock_next_entry(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- accept_spot(p_entry_id) — step 04, deliverable 6.
-- Sets accepted_at = now() ONLY if the entry is locked and still waiting.
-- Idempotent: re-accepting an already-accepted spot is a no-op, not an
-- error. Any other case (unknown id, not waiting, not locked) raises.
-- ---------------------------------------------------------------------------

create or replace function public.accept_spot(
  p_entry_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.queue_entries as qe
  set accepted_at = now()
  where qe.id = p_entry_id
    and qe.status = 'waiting'
    and qe.locked_next
    and qe.accepted_at is null;

  get diagnostics v_updated = row_count;

  if v_updated = 0 then
    if exists (
      select 1
      from public.queue_entries qe
      where qe.id = p_entry_id
        and qe.status = 'waiting'
        and qe.locked_next
        and qe.accepted_at is not null
    ) then
      -- Already accepted — idempotent no-op.
      return;
    end if;
    raise exception 'Only the locked next entry can accept its spot.'
      using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.accept_spot(uuid) from public;
grant execute on function public.accept_spot(uuid) to anon;

-- ---------------------------------------------------------------------------
-- reject_spot(p_entry_id) — step 04, deliverable 6.
-- Sets status = 'left' (voluntary guest reject; MASTER.md §10), releases
-- the lock fields, and purges the entry's entry_contacts and
-- notification_outbox rows in the same transaction (MASTER.md §8: every
-- entry-close path purges). Idempotent like leave_queue: an entry that is
-- no longer 'waiting' is left untouched. The handover refresh is triggered
-- server-side by the /api/reject route immediately after this RPC.
-- ---------------------------------------------------------------------------

create or replace function public.reject_spot(
  p_entry_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.queue_entries as qe
  set status = 'left',
      locked_next = false,
      locked_at = null,
      accepted_at = null,
      assigned_table_id = null
  where qe.id = p_entry_id
    and qe.status = 'waiting';

  -- Purge PII / notification rows for the closed entry (MASTER.md §8).
  delete from public.entry_contacts as ec
  where ec.entry_id = p_entry_id;

  delete from public.notification_outbox as ob
  where ob.entry_id = p_entry_id;
end;
$$;

revoke all on function public.reject_spot(uuid) from public;
grant execute on function public.reject_spot(uuid) to anon;

-- ---------------------------------------------------------------------------
-- leave_queue(p_entry_id) — re-created from step 03 to also release the
-- lock fields (step 04, deliverable 7). The handover refresh is triggered
-- server-side by the /api/leave route immediately after this RPC.
-- ---------------------------------------------------------------------------

create or replace function public.leave_queue(
  p_entry_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.queue_entries as qe
  set status = 'left',
      locked_next = false,
      locked_at = null,
      accepted_at = null,
      assigned_table_id = null
  where qe.id = p_entry_id
    and qe.status = 'waiting';

  -- Purge PII / notification rows for the closed entry (MASTER.md §8).
  delete from public.entry_contacts as ec
  where ec.entry_id = p_entry_id;

  delete from public.notification_outbox as ob
  where ob.entry_id = p_entry_id;
end;
$$;

revoke all on function public.leave_queue(uuid) from public;
grant execute on function public.leave_queue(uuid) to anon;

-- Ask PostgREST to reload its schema cache so the new RPCs are callable
-- immediately (Supabase usually does this automatically via DDL triggers).
notify pgrst, 'reload schema';
