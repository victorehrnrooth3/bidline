-- Step 05, deliverables 4 + 5: admin actions and the shared contact purge.
--
--   - purge_entry_data(p_entry_id): the ONE shared server-side helper that
--     deletes an entry's entry_contacts and notification_outbox rows
--     (MASTER.md §8, step 05 deliverable 5). Every path that moves an entry
--     out of 'waiting' calls it: the guest RPCs reject_spot / leave_queue
--     (re-created below to use it — same behavior as step 04) and the admin
--     RPCs admin_close_entry / admin_reset_queue. Execute is revoked from
--     anon/authenticated: guest-callable security-definer functions invoke
--     it internally as their owner, so the grant is not needed there.
--   - admin_close_entry(p_entry_id, p_status): mark seated / remove —
--     status change + lock release + purge in one transaction. service_role
--     only; called by POST /api/admin/action after admin-key verification.
--   - admin_manual_lock(p_venue_id, p_entry_id): simple-mode manual lock —
--     moves the lock to a chosen waiting entry (previous locked entry
--     returns to waiting, unlocked). Serializes on the venue row FOR UPDATE
--     like lock_next_entry. service_role only. The newly locked guest is
--     notified per step 04 via the client's realtime lock detection.
--   - admin_reset_queue(p_venue_id): all waiting entries → 'removed', each
--     purged. service_role only.
--
-- The handover refresh after every action is triggered server-side by the
-- /api/admin/action route (src/lib/refresh-next.ts), same as the guest
-- mutation routes.
--
-- Apply in the Supabase Dashboard SQL editor (the same way schema.sql,
-- seed.sql, step-02-join-queue.sql, step-03-bidding.sql and
-- step-04-next-lock.sql were applied), or `npx supabase db push` when the
-- CLI is linked. Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- purge_entry_data — the shared purge helper (step 05, deliverable 5).
-- ---------------------------------------------------------------------------

create or replace function public.purge_entry_data(
  p_entry_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.entry_contacts as ec
  where ec.entry_id = p_entry_id;

  delete from public.notification_outbox as ob
  where ob.entry_id = p_entry_id;
end;
$$;

revoke all on function public.purge_entry_data(uuid) from public;
revoke all on function public.purge_entry_data(uuid) from anon, authenticated;
grant execute on function public.purge_entry_data(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- reject_spot(p_entry_id) — re-created from step 04 to call the shared
-- purge helper. Behavior unchanged: status = 'left' (voluntary guest
-- reject), lock fields released, contact/outbox purged, idempotent for
-- entries that are no longer 'waiting'.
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

  perform public.purge_entry_data(p_entry_id);
end;
$$;

revoke all on function public.reject_spot(uuid) from public;
grant execute on function public.reject_spot(uuid) to anon;

-- ---------------------------------------------------------------------------
-- leave_queue(p_entry_id) — re-created from step 04 to call the shared
-- purge helper. Behavior unchanged: status = 'left', lock fields released,
-- contact/outbox purged, idempotent.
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

  perform public.purge_entry_data(p_entry_id);
end;
$$;

revoke all on function public.leave_queue(uuid) from public;
grant execute on function public.leave_queue(uuid) to anon;

-- ---------------------------------------------------------------------------
-- admin_close_entry(p_entry_id, p_status) — step 05, deliverable 4:
-- "mark seated" (p_status = 'seated') and "remove" / "skip next"
-- (p_status = 'removed'). Releases the lock fields and purges the entry's
-- contact/outbox rows in the same transaction (MASTER.md §8). Idempotent:
-- an entry that is no longer 'waiting' is left untouched (the purge is a
-- harmless no-op then). The handover refresh is triggered server-side by
-- the /api/admin/action route right after this RPC.
-- ---------------------------------------------------------------------------

create or replace function public.admin_close_entry(
  p_entry_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status not in ('seated', 'removed') then
    raise exception 'Invalid close status.' using errcode = 'P0002';
  end if;

  update public.queue_entries as qe
  set status = p_status,
      locked_next = false,
      locked_at = null,
      accepted_at = null,
      assigned_table_id = null
  where qe.id = p_entry_id
    and qe.status = 'waiting';

  perform public.purge_entry_data(p_entry_id);
end;
$$;

revoke all on function public.admin_close_entry(uuid, text) from public;
revoke all on function public.admin_close_entry(uuid, text) from anon, authenticated;
grant execute on function public.admin_close_entry(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- admin_manual_lock(p_venue_id, p_entry_id) — step 05, deliverable 4:
-- simple-mode manual lock. Moves the lock to the chosen waiting entry:
-- any currently locked waiting entry returns to waiting unlocked (its
-- accepted_at cleared), the chosen entry gets locked_next = true with
-- locked_at = now(). Runs as one transaction serialized on the venue row
-- FOR UPDATE (same pattern as lock_next_entry), so it cannot race the
-- refresh into two locks. Tables mode raises (tables-mode locking arrives
-- in step 08). Locking the already-locked entry is an idempotent no-op.
-- Returns true iff the entry holds the lock after this call.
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
  if exists (
    select 1
    from public.queue_entries qe
    where qe.id = p_entry_id
      and qe.status = 'waiting'
      and qe.locked_next
  ) then
    return true;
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

-- ---------------------------------------------------------------------------
-- admin_reset_queue(p_venue_id) — step 05, deliverable 4: "reset queue".
-- Sets every waiting entry to 'removed', releases lock fields and purges
-- each entry's contact/outbox rows. Serializes on the venue row FOR UPDATE
-- so it cannot race the refresh. Returns the number of entries removed.
-- ---------------------------------------------------------------------------

create or replace function public.admin_reset_queue(
  p_venue_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  perform 1
  from public.venues v
  where v.id = p_venue_id
  for update;

  if not found then
    raise exception 'Unknown venue.' using errcode = 'P0002';
  end if;

  for v_id in
    select qe.id
    from public.queue_entries qe
    where qe.venue_id = p_venue_id
      and qe.status = 'waiting'
  loop
    update public.queue_entries as qe
    set status = 'removed',
        locked_next = false,
        locked_at = null,
        accepted_at = null,
        assigned_table_id = null
    where qe.id = v_id;

    perform public.purge_entry_data(v_id);
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.admin_reset_queue(uuid) from public;
revoke all on function public.admin_reset_queue(uuid) from anon, authenticated;
grant execute on function public.admin_reset_queue(uuid) to service_role;

-- Ask PostgREST to reload its schema cache so the new RPCs are callable
-- immediately (Supabase usually does this automatically via DDL triggers).
notify pgrst, 'reload schema';
