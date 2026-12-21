-- Step 06, deliverable 3: the notification outbox enqueue on lock.
--
--   - admin_manual_lock(p_venue_id, p_entry_id): RE-CREATED from step 05 with
--     one behavior change — it now returns true ONLY when this call newly
--     acquired the lock, and false when the target entry already held the
--     lock (the idempotent no-op). The step-06 admin action route uses the
--     return value to enqueue the outbox notifications exactly once per lock
--     acquisition (re-locking an already-locked entry must not send duplicate
--     messages). All other behavior is unchanged: simple-mode only, serializes
--     on the venue row FOR UPDATE, moves the lock from the previous entry,
--     keeps locked_at/accepted_at on the no-op path. The /api/admin/action
--     route still answers 200 on the no-op and locked_at stays unchanged, so
--     the step-05 acceptance checks keep passing.
--
--   No other SQL changes are needed for step 06:
--   - notification_outbox already exists (schema.sql, step 01) with RLS
--     enabled and no anon/authenticated policies (MASTER.md §8).
--   - lock_next_entry (step 04) already returns true only on a new
--     acquisition, so the refresh path enqueues exactly once.
--   - purge_entry_data (step 05) already deletes an entry's
--     notification_outbox rows on every close path (deliverable 5).
--
-- Apply in the Supabase Dashboard SQL editor (the same way schema.sql,
-- seed.sql, step-02-join-queue.sql, step-03-bidding.sql,
-- step-04-next-lock.sql and step-05-admin.sql were applied), or
-- `npx supabase db push` when the CLI is linked. Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- admin_manual_lock(p_venue_id, p_entry_id) — re-created from step 05.
-- Returns true iff THIS call newly acquired the lock for p_entry_id;
-- false when the entry already held the lock (idempotent no-op).
-- ---------------------------------------------------------------------------

create or replace function public.admin_manual_lock(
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
begin
  -- 1. Serialize per venue + validate the venue exists.
  select v.config ->> 'venueMode' into v_mode
  from public.venues v
  where v.id = p_venue_id
  for update;

  if not found then
    raise exception 'Unknown venue.' using errcode = 'P0002';
  end if;

  -- 2. Simple mode only in this step (MASTER.md §3); tables mode is step 08.
  if v_mode = 'tables' then
    raise exception 'Manual lock is simple-mode only until step 08.'
      using errcode = 'P0002';
  end if;

  -- 3. The target must be a waiting entry of this venue.
  if not exists (
    select 1
    from public.queue_entries qe
    where qe.id = p_entry_id
      and qe.venue_id = p_venue_id
      and qe.status = 'waiting'
  ) then
    raise exception 'Only a waiting entry can be locked.'
      using errcode = 'P0002';
  end if;

  -- 4. Already locked → idempotent no-op (keeps locked_at / accepted_at).
  --    CHANGED in step 06: returns false (was true) so the caller can
  --    distinguish "newly acquired" from "already held" and enqueue the
  --    outbox notifications exactly once per lock acquisition.
  if exists (
    select 1
    from public.queue_entries qe
    where qe.id = p_entry_id
      and qe.status = 'waiting'
      and qe.locked_next
  ) then
    return false;
  end if;

  -- 5. Release any current lock: the previous locked entry returns to
  --    waiting, unlocked.
  update public.queue_entries as qe
  set locked_next = false,
      locked_at = null,
      accepted_at = null
  where qe.venue_id = p_venue_id
    and qe.status = 'waiting'
    and qe.locked_next;

  -- 6. Lock the chosen entry.
  update public.queue_entries as qe
  set locked_next = true,
      locked_at = now(),
      accepted_at = null
  where qe.id = p_entry_id
    and qe.venue_id = p_venue_id
    and qe.status = 'waiting';

  return true;
end;
$$;

revoke all on function public.admin_manual_lock(uuid, uuid) from public;
revoke all on function public.admin_manual_lock(uuid, uuid) from anon, authenticated;
grant execute on function public.admin_manual_lock(uuid, uuid) to service_role;

-- Ask PostgREST to reload its schema cache so the new RPCs are callable
-- immediately (Supabase usually does this automatically via DDL triggers).
notify pgrst, 'reload schema';
