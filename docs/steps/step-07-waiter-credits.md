# Step 07 — Wait credits ("super waiter" logic)

**Goal:** Long-waiting guests accrue wait credits that count toward their queue position,
rendered grey with a clock icon, explained via tooltip (no permanent legend). (MASTER.md §6.)

**Depends on:** Step 06 (all prior mechanics in place; admin can edit waiter params since
step 05).

## Deliverables

1. Extend `src/lib/ranking.ts` with `computeWaitCredits(entry, config, now)` implementing the
   MASTER.md §6 formula exactly (enabled switch, grace period, interval, amount, cap, `null`
   cap = uncapped). `rankEntries` now ranks non-locked entries by `cash + credits`, ties by
   joined-at; locked entries stay on top regardless of credits.
2. Mandatory Vitest coverage: disabled → 0; within grace → 0; exact interval boundaries (floor
   behavior); cap applied; `null` cap uncapped; tie-break still joined-at; retroactive config
   change; a locked entry stays #1 even when another entry's credits exceed its effective bid.
3. **Queue view rendering (normative, MASTER.md §6):**
   - Cash portion in **green**; credits portion in **grey** with a small **clock icon**, shown
     only when credits > 0.
   - **No permanent legend.** Breakdown via **tooltip** on the amount: hover on PC; on mobile,
     tap opens the tooltip and tapping anywhere else dismisses it.
   - Own entry always shows the full breakdown inline ("€5.00 bid + €1.50 wait credits",
     colored accordingly).
   - Joined-at (HH:MM) and party size remain visible on every row.
4. Live drift: keep/confirm the 30-second interval on the waiting screen that re-runs
   `rankEntries` with a fresh `now`.
5. Admin page: in the wait-credit section, a live preview line computed from current form
   values, e.g. "A guest waiting 45 minutes would have €1.00 in credits."
6. If implementation deviates from MASTER.md §4/§6 in any way, STOP and flag it — do not
   silently change normative logic.

## Acceptance criteria

- [ ] With waiter enabled (grace 20, 50 cents per 10 min, cap 300): a guest waiting 45 minutes
  shows exactly €1.00 in credits (grey + clock); 20 min → €0.00; 200 min → €3.00 cap.
- [ ] Tooltip shows the breakdown on hover (PC) and on tap with tap-elsewhere dismiss (mobile
  emulation); no always-visible legend exists.
- [ ] Own entry shows the inline breakdown at all times.
- [ ] Credits and positions update live (30 s re-rank); the locked next never loses #1.
- [ ] With `waiterEnabled = false`, rendering and ranking are identical to step 06 behavior.
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Tables mode (step 08) — but note credits feed the ranking used by seating assignment there.
- Payments, real notification providers, multi-venue.
