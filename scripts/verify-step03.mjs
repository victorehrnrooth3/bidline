// Step 03 acceptance verification against the configured Supabase project.
// Usage: node scripts/verify-step03.mjs
//
// PREREQUISITE: supabase/step-03-bidding.sql must have been applied
// (Supabase Dashboard SQL editor). Reads NEXT_PUBLIC_SUPABASE_URL /
// NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY from .env.local and exercises the
// increment_bid / leave_queue RPCs end-to-end with the anon key, exactly
// like the browser.
//
// Creates clearly-named TEST entries (first names like "TestBid%") and
// prints the cleanup SQL at the end (anon cannot delete rows; paste the
// statement in the SQL editor).

import { createClient } from '@supabase/supabase-js'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const env = {}
for (const line of readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) continue
  const eq = trimmed.indexOf('=')
  if (eq > 0) env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
}

const url = env.NEXT_PUBLIC_SUPABASE_URL
const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
if (!url || !key) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local')
  process.exit(1)
}

const supabase = createClient(url, key)
let failures = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

// Venue (single-venue app for now).
const { data: venue, error: vErr } = await supabase
  .from('venues')
  .select('id, name, config')
  .limit(1)
  .maybeSingle()
check('anon can read the venue', !vErr && !!venue, vErr?.message)
if (!venue) process.exit(1)
check('venue config exposes bidIncrementsCents [100, 200, 500]',
  JSON.stringify(venue.config?.bidIncrementsCents) === JSON.stringify([100, 200, 500]),
  JSON.stringify(venue.config?.bidIncrementsCents))

async function join(firstName, partySize, email = null) {
  const entryId = randomUUID()
  const { error } = await supabase.rpc('join_queue', {
    p_entry_id: entryId,
    p_venue_id: venue.id,
    p_first_name: firstName,
    p_party_size: partySize,
    p_email: email,
    p_phone: null,
  })
  return { entryId, error }
}

async function bid(entryId, amountCents) {
  return supabase.rpc('increment_bid', {
    entry_id: entryId,
    amount_cents: amountCents,
  })
}

async function leave(entryId) {
  return supabase.rpc('leave_queue', { p_entry_id: entryId })
}

async function waitingEntries() {
  const { data, error } = await supabase
    .from('queue_entries')
    .select('*')
    .eq('venue_id', venue.id)
    .eq('status', 'waiting')
  if (error) throw new Error(error.message)
  return data ?? []
}

// Ranking per MASTER.md §4 for the current step (no locks yet, wait
// credits are 0 until step 07): effective bid desc, joined-at asc.
function rankedIds(entries) {
  return entries
    .slice()
    .sort((a, b) =>
      a.cash_bid_cents !== b.cash_bid_cents
        ? b.cash_bid_cents - a.cash_bid_cents
        : a.joined_at < b.joined_at
          ? -1
          : 1,
    )
    .map((e) => e.id)
}

// --- 1. Join two test guests ------------------------------------------------

const a = await join('TestBidA', 2)
check('join: TestBidA succeeds', !a.error, a.error?.message)
const b = await join('TestBidB', 4)
check('join: TestBidB succeeds', !b.error, b.error?.message)
if (a.error || b.error) process.exit(1)

let queue = await waitingEntries()
check('both test entries are waiting',
  queue.some((e) => e.id === a.entryId) && queue.some((e) => e.id === b.entryId))
check('equal bids → earlier joiner (A) ranks first',
  JSON.stringify(rankedIds(queue.filter((e) => [a.entryId, b.entryId].includes(e.id)))) ===
    JSON.stringify([a.entryId, b.entryId]))

// --- 2. Bidding re-ranks: higher effective bid beats earlier joined-at ------

const bidB = await bid(b.entryId, 500)
check('increment_bid: €5 bid on B succeeds', !bidB.error, bidB.error?.message)

queue = await waitingEntries()
const bRow = queue.find((e) => e.id === b.entryId)
check('B cash_bid_cents == 500', bRow?.cash_bid_cents === 500, `got ${bRow?.cash_bid_cents}`)
check('after B bids, B ranks above A despite joining later (MASTER.md §4)',
  JSON.stringify(rankedIds(queue.filter((e) => [a.entryId, b.entryId].includes(e.id)))) ===
    JSON.stringify([b.entryId, a.entryId]))

// --- 3. RPC atomicity: rapid repeated clicks lose no increments -------------

const rapid = await Promise.all(Array.from({ length: 10 }, () => bid(a.entryId, 100)))
check('10 concurrent €1 bids on A all succeed',
  rapid.every((r) => !r.error),
  rapid.find((r) => r.error)?.error?.message)

queue = await waitingEntries()
const aRow = queue.find((e) => e.id === a.entryId)
check('A cash_bid_cents == exactly 1000 after 10 concurrent €1 bids (atomicity)',
  aRow?.cash_bid_cents === 1000, `got ${aRow?.cash_bid_cents}`)
check('with 1000 vs 500 cents, A ranks above B',
  JSON.stringify(rankedIds(queue.filter((e) => [a.entryId, b.entryId].includes(e.id)))) ===
    JSON.stringify([a.entryId, b.entryId]))

// --- 4. Validation -----------------------------------------------------------

const zeroBid = await bid(a.entryId, 0)
check('reject: amount_cents = 0', !!zeroBid.error, zeroBid.error?.message)

const negBid = await bid(a.entryId, -50)
check('reject: amount_cents = -50', !!negBid.error, negBid.error?.message)

const unknownBid = await bid(randomUUID(), 100)
check('reject: bid on unknown entry id', !!unknownBid.error, unknownBid.error?.message)

queue = await waitingEntries()
check('rejected bids changed nothing (A still 1000)',
  queue.find((e) => e.id === a.entryId)?.cash_bid_cents === 1000)

// --- 5. Leaving ---------------------------------------------------------------

const leaveB = await leave(b.entryId)
check('leave_queue: B leaves successfully', !leaveB.error, leaveB.error?.message)

queue = await waitingEntries()
check('B disappears from the waiting queue for everyone',
  !queue.some((e) => e.id === b.entryId))

const { data: bRowAll } = await supabase
  .from('queue_entries')
  .select('status')
  .eq('id', b.entryId)
  .maybeSingle()
check("B's row status == 'left'", bRowAll?.status === 'left', `got ${bRowAll?.status}`)

const bidAfterLeave = await bid(b.entryId, 100)
check('reject: bidding on an entry that already left', !!bidAfterLeave.error, bidAfterLeave.error?.message)

// Idempotent leave: leaving again is a no-op, not an error.
const leaveAgain = await leave(b.entryId)
check('leave_queue is idempotent (second leave is a no-op)', !leaveAgain.error, leaveAgain.error?.message)

// Contact purge (MASTER.md §8): C joins with an email, then leaves; the
// entry_contacts row must be deleted by leave_queue. Anon cannot read
// entry_contacts, so the verification query is printed under CLEANUP.
const c = await join('TestBidC', 2, 'testbidc@example.com')
check('join: TestBidC with email succeeds', !c.error, c.error?.message)
const leaveC = await leave(c.entryId)
check('leave_queue: C (with contact info) leaves successfully', !leaveC.error, leaveC.error?.message)

const leaveA = await leave(a.entryId)
check('leave_queue: A leaves successfully', !leaveA.error, leaveA.error?.message)

queue = await waitingEntries()
check('no test entries remain waiting',
  !queue.some((e) => [a.entryId, b.entryId, c.entryId].includes(e.id)))

// --- Cleanup ------------------------------------------------------------------

console.log('\n--- CLEANUP / MANUAL VERIFICATION ---')
console.log('Anon cannot delete rows or read entry_contacts. Paste these in the\nSupabase SQL editor:\n')
console.log('-- 1. Verify the contact purge: C left, so its contact row must be gone')
console.log('--    (returns 0 rows if the purge worked):')
console.log(`select ec.* from public.entry_contacts ec where ec.entry_id = '${c.entryId}';`)
console.log('\n-- 2. Remove all step-03 test entries (cascades to entry_contacts):')
console.log("delete from public.queue_entries where first_name like 'TestBid%';")

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
