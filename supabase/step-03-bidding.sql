-- Step 03, deliverables 2 + 4: the increment_bid and leave_queue
-- security-definer RPCs, plus the Realtime publication entry for venues
-- (so bidIncrementsCents config changes reach connected clients live —
-- step 03 acceptance criteria).
--
-- Apply in the Supabase Dashboard SQL editor (the same way schema.sql,
-- seed.sql and step-02-join-queue.sql were applied), or
-- `npx supabase db push` when the CLI is linked.
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- increment_bid(entry_id, amount_cents) — step 03, deliverable 2.
-- Atomically increments cash_bid_cents in a single UPDATE (never
-- read-modify-write from the client, which would race on rapid clicks).
-- Validates amount_cents > 0 and updates ONLY 'waiting' entries; raises
-- when no waiting entry matches (unknown id, or the entry already left /
-- was seated / removed).
--
-- Parameter names follow the step file's mandated signature. They are
-- safe here because queue_entries has no columns named entry_id or
-- amount_cents, so plpgsql substitutes the parameters unambiguously.
-- ---------------------------------------------------------------------------

create or replace function public.increment_bid(
  entry_id uuid,
  amount_cents integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if amount_cents is null or amount_cents <= 0 then
    raise exception 'Bid amount must be a positive number of cents.'
      using errcode = 'P0001';
  end if;

  update public.queue_entries as qe
  set cash_bid_cents = qe.cash_bid_cents + amount_cents
  where qe.id = entry_id
    and qe.status = 'waiting';

  get diagnostics v_updated = row_count;

  if v_updated = 0 then
    raise exception 'This entry is no longer in the queue.'
      using errcode = 'P0002';
  end if;
end;
$$;

-- Lock down execution: no PUBLIC execute, anon only (the browser role).
revoke all on function public.increment_bid(uuid, integer) from public;
grant execute on function public.increment_bid(uuid, integer) to anon;

-- ---------------------------------------------------------------------------
-- leave_queue(p_entry_id) — step 03, deliverable 4.
-- Sets status = 'left' (voluntary guest leave; MASTER.md §10). Idempotent:
-- an entry that is no longer 'waiting' is left untouched. Purges the
-- entry's entry_contacts and notification_outbox rows in the same
-- transaction (MASTER.md §8 / §14.10: every entry-close path purges).
-- Lock release on leave is wired in step 04 when locks exist.
--
-- The parameter is p_entry_id (codebase convention, like join_queue)
-- because entry_contacts/notification_outbox DO have an entry_id column;
-- an unqualified entry_id parameter would collide with it in plpgsql.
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
  set status = 'left'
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

-- ---------------------------------------------------------------------------
-- Realtime: the /waiting screen also subscribes to venues changes so a
-- bidIncrementsCents config edit reaches connected clients without a
-- reload (step 03 acceptance criteria). queue_entries was added to the
-- publication in step 02.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'venues'
  ) then
    execute 'alter publication supabase_realtime add table public.venues';
  end if;
end;
$$;

-- Ask PostgREST to reload its schema cache so the new RPCs are callable
-- immediately (Supabase usually does this automatically via DDL triggers).
notify pgrst, 'reload schema';
