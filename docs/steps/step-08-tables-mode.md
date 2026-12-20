# Step 08 — Tables mode & need-tier seating

**Goal:** Table-aware seating: the admin manages tables and marks them free; the system
auto-assigns the best party using need-tier logic, with multi-lock and the admin's
rankFirst/bestFit policy toggle. (MASTER.md §3 tables mode, §5.)

**Depends on:** Step 07 (all guest, admin, lock and notification mechanics exist).

## Deliverables

1. `src/lib/seating.ts` (pure functions + Vitest): `tableClasses(tables)`,
   `needTier(partySize, classes)` (smallest class ≥ party size, null if none),
   `selectPartyForTable(candidates, table, classes, config, now)` implementing MASTER.md §5
   exactly: eligibility `party_size ≤ capacity`; `rankFirst` = highest-ranked candidate
   (eligibility checks only — a table never waits empty for a non-fitting top party);
   `bestFit` = highest need tier, ties broken by queue rank. **Include MASTER.md §5 examples
   A and B verbatim as test cases**, plus: party larger than every class → null (unseatable);
   empty candidates → null.
2. **Admin tables UI** (in `/admin`): list tables (label, capacity, status, assigned party
   display name when reserved/occupied); add / edit / delete tables; **mark free** (sets
   `freed_at = now`, triggers an assignment run) and **mark occupied** actions.
3. **Assignment run** (server-side route, e.g. `POST /api/assign-tables`, called on table-free
   events and from the scheduled refresh): process free tables **greedily, oldest `freed_at`
   first**; for each, select a party per policy; lock the winner (`locked_next`, `locked_at`),
   set `assigned_table_id`, table → `reserved`, and send notifications via the step-06 outbox +
   step-04 browser paths; re-compute candidates after each assignment. Concurrency-safe and
   idempotent.
4. **Multi-lock:** remove single-lock assumptions everywhere (ranking already orders locked
   entries by `locked_at`); the simple-mode single-lock rule stays app-level in the refresh
   route and applies only when `venueMode = 'simple'`.
5. **Guest waiting screen:** your own locked entry shows its assigned table label
   ("You're next — Patio"); public rows show the Next badge only — never other parties' table
   assignments (MASTER.md §8).
6. **Admin queue overview:** show the assigned table per locked entry; **manual lock** in
   tables mode = admin picks a waiting party + a free table → lock + assign + notify.
7. **Release flows in tables mode:** skip/remove of a locked entry → lock released, its table
   returns to `free` (`freed_at = now`) → assignment run re-fills it automatically; mark seated
   → table `occupied` (admin marks it free later, triggering the next run).
8. **Mode switch:** changing `venueMode` releases all locks, clears assignments and resets all
   tables to `free` (admin confirms in a dialog).
9. **Unseatable warning:** admin sees a flag on any waiting party whose size exceeds all table
   capacities.

## Acceptance criteria

- [ ] With seeded tables and waiting 2p@pos1, 2p@pos2, 3p@pos3, marking `Patio` (cap 4) free
  under `bestFit` locks + assigns + notifies the **3-person party**; table shows reserved.
- [ ] Example B: waiting 3p@pos1, 4p@pos2, a cap-4 table frees under `bestFit` → the
  **3p@pos1** wins (rank breaks the same-tier tie).
- [ ] Under `rankFirst`, the same free table goes to the highest-ranked eligible party —
  including the edge case where the top-ranked party doesn't fit: the table goes to the
  highest-ranked party that DOES fit (never held empty).
- [ ] Two tables freed at once → two locks assigned greedily, oldest `freed_at` first.
- [ ] Skipping the locked party frees the table and the assignment run automatically fills it
  with the next best candidate.
- [ ] Switching venue mode resets locks/tables as specified; an unseatable party is flagged.
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Optimal (non-greedy) assignment, table cleaning states, auto no-show — deferred (MASTER.md
  §12). Hardening is step 09.
