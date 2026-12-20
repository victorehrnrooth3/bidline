// Step 04 acceptance verification against the configured Supabase project
// and a running Next.js dev server.
// Usage: node scripts/verify-step04.mjs
//
// PREREQUISITES:
//   1. supabase/step-04-next-lock.sql applied (Supabase Dashboard SQL editor).
//   2. .env.local has NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
//      SUPABASE_SERVICE_ROLE_KEY and CRON_SECRET set.
//   3. `npm run dev` running (default BASE_URL http://localhost:3000; override
//      with BASE_URL env). Restart the dev server after editing .env.local.
//
// The script exercises the /api/* routes over HTTP exactly like the browser,
// and uses the service-role client only for test setup and DB assertions
// (accepted_at, lock counts, contact purge) that anon cannot read.
//
// With the user's approval, it first clears the waiting queue via the
// leave_queue RPC (leftover manual-test entries), and deletes its own
// TestLock% rows at the end. Clearly-named TEST entries only.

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
const anonKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY
const cronSecret = env.CRON_SECRET
const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

if (!url || !anonKey) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local')
  process.exit(1)
}
if (!serviceKey) {
  console.error('Missing SUPABASE_SERVICE_ROLE_KEY in .env.local (uncomment it or paste the sb_secret_... key from the dashboard).')
  process.exit(1)
}
if (!cronSecret) {
  console.error('Missing CRON_SECRET in .env.local.')
  process.exit(1)
}

const anon = createClient(url, anonKey)
const service = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

let failures = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

// --- Preflight --------------------------------------------------------------

let serverUp = true
try {
  const response = await fetch(`${BASE}/`)
  serverUp = response.ok
} catch {
  serverUp = false
}
check(`dev server reachable at ${BASE}`, serverUp, serverUp ? undefined : 'start `npm run dev` first (and restart it after editing .env.local)')
if (!serverUp) process.exit(1)

const { data: venue, error: vErr } = await anon
  .from('venues')
  .select('id, name, config')
  .limit(1)
  .maybeSingle()
check('anon can read the venue', !vErr && !!venue, vErr?.message)
if (!venue) process.exit(1)
const venueId = venue.id

// --- HTTP helper (exactly like the browser) ---------------------------------

async function api(pathname, body, secret) {
  const headers = { 'Content-Type': 'application/json' }
  if (secret) headers.Authorization = `Bearer ${secret}`
  const response = await fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await response.json().catch(() => null)
  return { status: response.status, json }
}

async function join(firstName, partySize, email = null) {
  const entryId = randomUUID()
  const result = await api('/api/join', {
    entryId,
    venueId,
    firstName,
    partySize,
    email,
    phone: null,
  })
  return { entryId, ...result }
}

// --- DB helpers ---------------------------------------------------------------

async function waitingRows() {
  const { data, error } = await service
    .from('queue_entries')
    .select('*')
    .eq('venue_id', venueId)
    .eq('status', 'waiting')
  if (error) throw new Error(error.message)
  return data ?? []
}

async function rowById(entryId) {
  const { data, error } = await service
    .from('queue_entries')
    .select('*')
    .eq('id', entryId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

/** Ranking per MASTER.md §4 for this step (credits are 0 until step 07). */
function rankedIds(entries) {
  return entries
    .slice()
    .sort((a, b) => {
      if (a.locked_next !== b.locked_next) return a.locked_next ? -1 : 1
      if (a.locked_next && b.locked_next) {
        return (a.locked_at ?? a.joined_at) < (b.locked_at ?? b.joined_at) ? -1 : 1
      }
      if (a.cash_bid_cents !== b.cash_bid_cents) return b.cash_bid_cents - a.cash_bid_cents
      return a.joined_at < b.joined_at ? -1 : 1
    })
    .map((e) => e.id)
}

async function setVenueMode(mode) {
  const { data: current, error } = await service
    .from('venues')
    .select('config')
    .eq('id', venueId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const config = { ...current.config, venueMode: mode }
  const { error: uErr } = await service
    .from('venues')
    .update({ config })
    .eq('id', venueId)
  if (uErr) throw new Error(uErr.message)
}

async function unlockAllWaiting() {
  const { error } = await service
    .from('queue_entries')
    .update({ locked_next: false, locked_at: null, accepted_at: null })
    .eq('venue_id', venueId)
    .eq('status', 'waiting')
  if (error) throw new Error(error.message)
}

// --- 0. Setup: simple mode + clear the queue (approved) -----------------------

await setVenueMode('simple')

const preExisting = await waitingRows()
if (preExisting.length > 0) {
  console.log(`\nClearing ${preExisting.length} leftover waiting entries via leave_queue (approved)...`)
  for (const entry of preExisting) {
    const { error } = await anon.rpc('leave_queue', { p_entry_id: entry.id })
    if (error) {
      console.error(`  could not clear ${entry.display_name}: ${error.message}`)
      process.exit(1)
    }
  }
}
check('queue is empty before the tests', (await waitingRows()).length === 0)

// Remove stale rows from previous runs of this script.
await service.from('queue_entries').delete().like('first_name', 'TestLock%')

// --- 1. Protection (deliverable 3) --------------------------------------------

const noAuth = await api('/api/refresh-next', undefined)
check('POST /api/refresh-next without a secret → 401', noAuth.status === 401, `got ${noAuth.status}`)

const wrongAuth = await api('/api/refresh-next', undefined, 'wrong-secret')
check('POST /api/refresh-next with a wrong secret → 401', wrongAuth.status === 401, `got ${wrongAuth.status}`)

const anonLock = await anon.rpc('lock_next_entry', {
  p_venue_id: venueId,
  p_entry_id: randomUUID(),
})
check('anon cannot execute lock_next_entry directly', !!anonLock.error, anonLock.error?.message)

// --- 2. Join an empty queue → immediately locked ------------------------------

const a = await join('TestLockA', 2)
check('join: TestLockA succeeds via POST /api/join', a.status === 200 && a.json?.ok === true, JSON.stringify(a.json))

let aRow = await rowById(a.entryId)
check('A is waiting', aRow?.status === 'waiting')
check('A is locked immediately (empty queue → hit #1 → locked)', aRow?.locked_next === true && !!aRow?.locked_at, `locked_next=${aRow?.locked_next} locked_at=${aRow?.locked_at}`)

// --- 3. Second guest joins; lock holds ----------------------------------------

const b = await join('TestLockB', 4)
check('join: TestLockB succeeds', b.status === 200 && b.json?.ok === true, JSON.stringify(b.json))

let queue = await waitingRows()
let bRow = queue.find((e) => e.id === b.entryId)
aRow = queue.find((e) => e.id === a.entryId)
check('B is waiting and NOT locked', bRow?.status === 'waiting' && bRow?.locked_next === false)
check('A remains the only locked entry', queue.filter((e) => e.locked_next).length === 1 && aRow?.locked_next === true)
check('ranking: locked A #1, B #2', JSON.stringify(rankedIds(queue)) === JSON.stringify([a.entryId, b.entryId]))

// --- 4. B outbids A → A stays #1 locked (the lock stops bids displacing #1) ---

const bidB = await api('/api/bid', { entryId: b.entryId, amountCents: 500 })
check('bid: B bids €5 via POST /api/bid', bidB.status === 200 && bidB.json?.ok === true, JSON.stringify(bidB.json))

queue = await waitingRows()
bRow = queue.find((e) => e.id === b.entryId)
aRow = queue.find((e) => e.id === a.entryId)
check('B cash_bid_cents == 500', bRow?.cash_bid_cents === 500, `got ${bRow?.cash_bid_cents}`)
check('A remains locked #1 despite B outbidding', aRow?.locked_next === true && JSON.stringify(rankedIds(queue)) === JSON.stringify([a.entryId, b.entryId]))

// --- 5. Accept -----------------------------------------------------------------

const acceptA = await api('/api/accept', { entryId: a.entryId })
check('accept: A accepts via POST /api/accept', acceptA.status === 200 && acceptA.json?.ok === true, JSON.stringify(acceptA.json))

aRow = await rowById(a.entryId)
check('A accepted_at is set (verify in DB)', !!aRow?.accepted_at, `accepted_at=${aRow?.accepted_at}`)
const firstAcceptedAt = aRow?.accepted_at

const acceptAgain = await api('/api/accept', { entryId: a.entryId })
aRow = await rowById(a.entryId)
check('re-accept is idempotent (no error, timestamp unchanged)',
  acceptAgain.status === 200 && aRow?.accepted_at === firstAcceptedAt)

const acceptB = await api('/api/accept', { entryId: b.entryId })
bRow = await rowById(b.entryId)
check('accept on a non-locked entry is rejected', acceptB.status === 400 && !bRow?.accepted_at, `status=${acceptB.status} ${JSON.stringify(acceptB.json)}`)

// --- 6. Reject → handover locks B exactly once ---------------------------------

const rejectA = await api('/api/reject', { entryId: a.entryId })
check('reject: A rejects via POST /api/reject', rejectA.status === 200 && rejectA.json?.ok === true, JSON.stringify(rejectA.json))

aRow = await rowById(a.entryId)
check("A is 'left' with the lock released", aRow?.status === 'left' && aRow?.locked_next === false)

queue = await waitingRows()
bRow = queue.find((e) => e.id === b.entryId)
check('handover: B is now locked', bRow?.locked_next === true && !!bRow?.locked_at)
check('exactly one locked waiting entry after handover', queue.filter((e) => e.locked_next).length === 1)

const bLockedAt = bRow?.locked_at
for (let i = 0; i < 3; i++) {
  await api('/api/refresh-next', undefined, cronSecret)
}
queue = await waitingRows()
check('repeated refreshes are idempotent (B keeps the same lock, still exactly one)',
  queue.filter((e) => e.locked_next).length === 1 &&
    queue.find((e) => e.id === b.entryId)?.locked_at === bLockedAt)

// --- 7. Leave while locked → handover locks C exactly once ----------------------

const c = await join('TestLockC', 2)
check('join: TestLockC succeeds', c.status === 200 && c.json?.ok === true, JSON.stringify(c.json))
queue = await waitingRows()
check('C is not locked while B holds the lock', queue.find((e) => e.id === c.entryId)?.locked_next === false)

const leaveB = await api('/api/leave', { entryId: b.entryId })
check('leave: B leaves via POST /api/leave', leaveB.status === 200 && leaveB.json?.ok === true, JSON.stringify(leaveB.json))

bRow = await rowById(b.entryId)
check("B is 'left' with the lock released", bRow?.status === 'left' && bRow?.locked_next === false)

queue = await waitingRows()
check('handover: C is locked exactly once', queue.filter((e) => e.locked_next).length === 1 && queue.find((e) => e.id === c.entryId)?.locked_next === true)

// --- 8. Reject purges contact data (MASTER.md §8) -------------------------------

const d = await join('TestLockD', 2, 'testlockd@example.com')
check('join: TestLockD with email succeeds', d.status === 200 && d.json?.ok === true, JSON.stringify(d.json))

const rejectD = await api('/api/reject', { entryId: d.entryId })
check('reject: D rejects', rejectD.status === 200 && rejectD.json?.ok === true, JSON.stringify(rejectD.json))

const { data: dContact } = await service
  .from('entry_contacts')
  .select('entry_id')
  .eq('entry_id', d.entryId)
  .maybeSingle()
check('reject purged the entry_contacts row', !dContact)

// --- 9. Concurrency: parallel refreshes never produce two locks -----------------

const e = await join('TestLockE', 3)
check('join: TestLockE succeeds', e.status === 200 && e.json?.ok === true, JSON.stringify(e.json))

// Set up "waiting entries, no lock" (impossible via public paths — every
// mutation refreshes) using the service role, then race the refreshes.
await unlockAllWaiting()
queue = await waitingRows()
check('setup: waiting entries exist with no lock', queue.length >= 2 && queue.every((x) => !x.locked_next))
const expectedTop = rankedIds(queue)[0]

const race = await Promise.all(
  Array.from({ length: 10 }, () => api('/api/refresh-next', undefined, cronSecret)),
)
check('10 concurrent refreshes all succeed', race.every((r) => r.status === 200))

queue = await waitingRows()
const lockedAfterRace = queue.filter((x) => x.locked_next)
check('two concurrent refreshes never produce two locked entries (exactly one lock)',
  lockedAfterRace.length === 1, `got ${lockedAfterRace.length}`)
check('the locked entry is the top-ranked one', lockedAfterRace[0]?.id === expectedTop)
check('exactly one refresh reported newlyLocked=true',
  race.filter((r) => r.json?.newlyLocked === true).length === 1)

// --- 10. Tables mode → refresh no-ops -------------------------------------------

await setVenueMode('tables')
await unlockAllWaiting()
const tablesRefresh = await api('/api/refresh-next', undefined, cronSecret)
queue = await waitingRows()
check('tables mode: refresh no-ops (no lock acquired)',
  tablesRefresh.status === 200 && tablesRefresh.json?.newlyLocked === false && queue.every((x) => !x.locked_next))

await setVenueMode('simple')
const backToSimple = await api('/api/refresh-next', undefined, cronSecret)
queue = await waitingRows()
check('back to simple mode: refresh locks the top-ranked entry again',
  backToSimple.json?.newlyLocked === true && queue.filter((x) => x.locked_next).length === 1)

// --- Cleanup ---------------------------------------------------------------------

await service.from('queue_entries').delete().like('first_name', 'TestLock%')
await setVenueMode('simple')
check('cleanup: no TestLock% rows remain',
  (await service.from('queue_entries').select('id').like('first_name', 'TestLock%')).data?.length === 0)

console.log('\n--- MANUAL BROWSER CHECKS (cannot be verified by this script) ---')
console.log('1. Join in one browser session → the row shows the amber "Next" badge and the')
console.log('   in-app "You\'re next!" banner fires once; the "You\'re next" panel shows')
console.log('   Accept your spot / Reject your spot.')
console.log('2. Click "Enable notifications" (explicit prompt) before being locked → the')
console.log('   system notification fires on lock; deny permission → banner only, no errors.')
console.log('3. Reload the page while locked → no duplicate banner/notification (exactly once')
console.log('   per lock acquisition, also across reconnects and realtime replays).')
console.log('4. Accept → panel shows the accepted state; Reject in a second session → routed')
console.log('   back to / and the next guest is locked + notified.')
console.log('5. Schedule: point any 15–30 s cron at POST /api/refresh-next with')
console.log('   `Authorization: Bearer <CRON_SECRET>` (e.g. pg_cron via Supabase, or an')
console.log('   external scheduler). Mutation paths already refresh server-side.')

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
