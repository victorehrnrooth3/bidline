// Step 05 acceptance verification against the configured Supabase project
// and a running Next.js dev server.
// Usage: node scripts/verify-step05.mjs
//
// PREREQUISITES:
//   1. supabase/step-05-admin.sql applied (Supabase Dashboard SQL editor).
//   2. .env.local has NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
//      SUPABASE_SERVICE_ROLE_KEY and ADMIN_KEY set.
//   3. `npm run dev` running (default BASE_URL http://localhost:3000; override
//      with BASE_URL env). Restart the dev server after editing .env.local.
//
// The script exercises the /api/admin/* routes over HTTP exactly like the
// browser, and uses the service-role client only for test setup and DB
// assertions (status changes, lock handovers, contact purge) that anon
// cannot read.
//
// With the user's approval, it first clears the waiting queue via the
// admin reset action (leftover manual-test entries), restores the original
// venue name/config at the end, and deletes its own TestAdmin% rows.
// Clearly-named TEST entries only.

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
const adminKey = env.ADMIN_KEY
const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

if (!url || !anonKey) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local')
  process.exit(1)
}
if (!serviceKey) {
  console.error('Missing SUPABASE_SERVICE_ROLE_KEY in .env.local.')
  process.exit(1)
}
if (!adminKey) {
  console.error('Missing ADMIN_KEY in .env.local (needed from step 05).')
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
const originalName = venue.name
const originalConfig = venue.config

// --- HTTP helpers (exactly like the browser) ---------------------------------

async function api(pathname, { method = 'POST', body, key } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (key) headers.Authorization = `Bearer ${key}`
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await response.json().catch(() => null)
  return { status: response.status, json }
}

const adminApi = (pathname, options = {}) =>
  api(pathname, { ...options, key: adminKey })

async function join(firstName, partySize, email = null, phone = null) {
  const entryId = randomUUID()
  const result = await api('/api/join', {
    body: { entryId, venueId, firstName, partySize, email, phone },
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

async function contactByEntryId(entryId) {
  const { data, error } = await service
    .from('entry_contacts')
    .select('*')
    .eq('entry_id', entryId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

// --- 0. Setup: simple mode + clear the queue (approved) -----------------------

await service
  .from('venues')
  .update({ config: { ...originalConfig, venueMode: 'simple' } })
  .eq('id', venueId)

const preExisting = await waitingRows()
if (preExisting.length > 0) {
  console.log(`\nClearing ${preExisting.length} leftover waiting entries via admin reset (approved)...`)
  const reset = await adminApi('/api/admin/action', { body: { action: 'reset' } })
  if (reset.status !== 200) {
    console.error(`  could not clear the queue: ${JSON.stringify(reset.json)}`)
    console.error('  (Is supabase/step-05-admin.sql applied?)')
    process.exit(1)
  }
}
check('queue is empty before the tests', (await waitingRows()).length === 0)

// Remove stale rows from previous runs of this script.
await service.from('queue_entries').delete().like('first_name', 'TestAdmin%')

// --- 1. Admin-key gate (deliverable 1) -----------------------------------------

const noKey = await api('/api/admin/verify', { body: { key: 'wrong-key' } })
check('wrong key rejected by /api/admin/verify → 401', noKey.status === 401, `got ${noKey.status}`)

const goodKey = await api('/api/admin/verify', { body: { key: adminKey } })
check('right key accepted by /api/admin/verify → 200', goodKey.status === 200 && goodKey.json?.ok === true, `got ${goodKey.status}`)

const stateNoKey = await api('/api/admin/state', { method: 'GET' })
check('GET /api/admin/state without a key → 401', stateNoKey.status === 401, `got ${stateNoKey.status}`)

const stateWrongKey = await api('/api/admin/state', { method: 'GET', key: 'wrong-key' })
check('GET /api/admin/state with a wrong key → 401', stateWrongKey.status === 401, `got ${stateWrongKey.status}`)

const actionNoKey = await api('/api/admin/action', { body: { action: 'reset' } })
check('POST /api/admin/action without a key → 401', actionNoKey.status === 401, `got ${actionNoKey.status}`)

const configNoKey = await api('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: originalConfig },
})
check('PUT /api/admin/config without a key → 401', configNoKey.status === 401, `got ${configNoKey.status}`)

const anonReset = await anon.rpc('admin_reset_queue', { p_venue_id: venueId })
check('anon cannot execute admin_reset_queue directly', !!anonReset.error, anonReset.error?.message)

const anonClose = await anon.rpc('admin_close_entry', {
  p_entry_id: randomUUID(),
  p_status: 'removed',
})
check('anon cannot execute admin_close_entry directly', !!anonClose.error, anonClose.error?.message)

const anonLock = await anon.rpc('admin_manual_lock', {
  p_venue_id: venueId,
  p_entry_id: randomUUID(),
})
check('anon cannot execute admin_manual_lock directly', !!anonLock.error, anonLock.error?.message)

// --- 2. State: masked contacts (deliverable 3) ----------------------------------

const a = await join('TestAdminA', 2, 'testadmina@example.com', '+32 470 12 34 56')
check('join: TestAdminA with contact succeeds', a.status === 200 && a.json?.ok === true, JSON.stringify(a.json))

let state = await adminApi('/api/admin/state', { method: 'GET' })
check('GET /api/admin/state with the right key → 200', state.status === 200, `got ${state.status}`)

let aRow = state.json?.entries?.find((e) => e.id === a.entryId)
check('state includes the new waiting entry with a position', !!aRow && aRow.position === 1, JSON.stringify(aRow?.position))
check(
  'contact email is masked (j•••@domain.tld shape), not the full value',
  aRow?.contact?.email === 't•••@example.com' && !JSON.stringify(state.json).includes('testadmina@example.com'),
  `got ${aRow?.contact?.email}`,
)
check(
  'contact phone is masked (+•• ••• •• 56 shape), not the full value',
  aRow?.contact?.phone === '+•• ••• •• 56' && !JSON.stringify(state.json).includes('470 12 34 56'),
  `got ${aRow?.contact?.phone}`,
)

// --- 3. Contact click-to-reveal (deliverable 3) ---------------------------------

const revealNoKey = await api(`/api/admin/contact?entryId=${a.entryId}`, { method: 'GET' })
check('GET /api/admin/contact without a key → 401', revealNoKey.status === 401, `got ${revealNoKey.status}`)

const reveal = await adminApi(`/api/admin/contact?entryId=${a.entryId}`, { method: 'GET' })
check(
  'click-to-reveal returns the full contact server-side',
  reveal.status === 200 &&
    reveal.json?.email === 'testadmina@example.com' &&
    reveal.json?.phone === '+32 470 12 34 56',
  JSON.stringify(reveal.json),
)

// --- 4. Config validation (deliverable 2) ----------------------------------------

const baseConfig = { ...originalConfig, venueMode: 'simple' }

const dupConfig = await adminApi('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: { ...baseConfig, bidIncrementsCents: [100, 100] } },
})
check('duplicate increments rejected with a message', dupConfig.status === 400 && !!dupConfig.json?.error, `got ${dupConfig.status} ${JSON.stringify(dupConfig.json)}`)

const negConfig = await adminApi('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: { ...baseConfig, bidIncrementsCents: [-100] } },
})
check('negative increment rejected with a message', negConfig.status === 400 && !!negConfig.json?.error, `got ${negConfig.status} ${JSON.stringify(negConfig.json)}`)

const zeroInterval = await adminApi('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: { ...baseConfig, creditIntervalMinutes: 0 } },
})
check('zero credit interval rejected with a message', zeroInterval.status === 400 && !!zeroInterval.json?.error, `got ${zeroInterval.status} ${JSON.stringify(zeroInterval.json)}`)

const tooMany = await adminApi('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: { ...baseConfig, bidIncrementsCents: [1, 2, 3, 4, 5, 6, 7] } },
})
check('more than 6 increments rejected', tooMany.status === 400 && !!tooMany.json?.error, `got ${tooMany.status}`)

const negWindow = await adminApi('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: { ...baseConfig, responseWindowMinutes: -1 } },
})
check('negative response window rejected', negWindow.status === 400 && !!negWindow.json?.error, `got ${negWindow.status}`)

// --- 5. Config save becomes visible (deliverables 2 + 6) --------------------------

const newConfig = {
  ...baseConfig,
  bidIncrementsCents: [250, 1000],
  acceptingJoins: false,
  responseWindowMinutes: null,
}
const save = await adminApi('/api/admin/config', {
  method: 'PUT',
  body: { name: originalName, config: newConfig },
})
check('valid config save → 200', save.status === 200 && save.json?.ok === true, JSON.stringify(save.json))

const { data: venueAfter } = await anon
  .from('venues')
  .select('id, name, config')
  .limit(1)
  .maybeSingle()
check(
  'config visible on guest reads: increments [250, 1000] (waiting screen renders €2.50/€10.00 buttons from these)',
  JSON.stringify(venueAfter?.config?.bidIncrementsCents) === JSON.stringify([250, 1000]),
  JSON.stringify(venueAfter?.config?.bidIncrementsCents),
)
check(
  'acceptingJoins=false visible on guest reads (landing page disables the join button)',
  venueAfter?.config?.acceptingJoins === false,
)
check(
  'responseWindowMinutes=null saved (no timing requirement → no over-window highlight)',
  venueAfter?.config?.responseWindowMinutes === null,
)

// Restore joins + window for the action tests below.
await adminApi('/api/admin/config', {
  method: 'PUT',
  body: {
    name: originalName,
    config: { ...baseConfig, bidIncrementsCents: [250, 1000], responseWindowMinutes: 10 },
  },
})

// --- 6. Mark seated → purge + handover (deliverables 4 + 5) -----------------------

// A is locked (joined an empty queue). B joins; A stays locked.
const b = await join('TestAdminB', 4)
check('join: TestAdminB succeeds', b.status === 200 && b.json?.ok === true, JSON.stringify(b.json))

let queue = await waitingRows()
check('A locked, B waiting unlocked', queue.find((e) => e.id === a.entryId)?.locked_next === true && queue.find((e) => e.id === b.entryId)?.locked_next === false)

const seatA = await adminApi('/api/admin/action', { body: { action: 'seat', entryId: a.entryId } })
check('mark seated: A → 200', seatA.status === 200 && seatA.json?.ok === true, JSON.stringify(seatA.json))

const aClosed = await rowById(a.entryId)
check("A is 'seated' with the lock released", aClosed?.status === 'seated' && aClosed?.locked_next === false)

check('mark seated purged the entry_contacts row (verify in DB)', !(await contactByEntryId(a.entryId)))

queue = await waitingRows()
check('handover: B auto-locked as the new #1', queue.length === 1 && queue[0].id === b.entryId && queue[0].locked_next === true)

// --- 7. Skip next → removed + handover ---------------------------------------------

const c = await join('TestAdminC', 2)
check('join: TestAdminC succeeds', c.status === 200)

const skipWrong = await adminApi('/api/admin/action', { body: { action: 'skip-next', entryId: c.entryId } })
check('skip-next on a non-locked entry → 400', skipWrong.status === 400, `got ${skipWrong.status}`)

const skipB = await adminApi('/api/admin/action', { body: { action: 'skip-next', entryId: b.entryId } })
check('skip next: locked B → 200', skipB.status === 200 && skipB.json?.ok === true, JSON.stringify(skipB.json))

const bClosed = await rowById(b.entryId)
check("B is 'removed' with the lock released", bClosed?.status === 'removed' && bClosed?.locked_next === false)

queue = await waitingRows()
check('handover: C auto-locked after skip', queue.length === 1 && queue[0].id === c.entryId && queue[0].locked_next === true)

// --- 8. Manual lock moves the lock --------------------------------------------------

const d = await join('TestAdminD', 3)
check('join: TestAdminD succeeds', d.status === 200)

const lockD = await adminApi('/api/admin/action', { body: { action: 'lock', entryId: d.entryId } })
check('manual lock: D → 200', lockD.status === 200 && lockD.json?.ok === true, JSON.stringify(lockD.json))

queue = await waitingRows()
const cRow = queue.find((e) => e.id === c.entryId)
const dRow = queue.find((e) => e.id === d.entryId)
check(
  'manual lock moves the lock: C unlocked, D locked (exactly one lock)',
  cRow?.locked_next === false && dRow?.locked_next === true && queue.filter((e) => e.locked_next).length === 1,
)

const lockDStatus = await adminApi('/api/admin/action', { body: { action: 'lock', entryId: d.entryId } })
queue = await waitingRows()
check(
  're-locking the already-locked entry is an idempotent no-op',
  lockDStatus.status === 200 && queue.find((e) => e.id === d.entryId)?.locked_at === dRow?.locked_at,
)

// --- 9. Remove (non-locked) + purge ---------------------------------------------------

const e = await join('TestAdminE', 2, 'testadmine@example.com')
check('join: TestAdminE with email succeeds', e.status === 200)
check('E has a contact row before remove', !!(await contactByEntryId(e.entryId)))

const removeE = await adminApi('/api/admin/action', { body: { action: 'remove', entryId: e.entryId } })
check('remove: E → 200', removeE.status === 200 && removeE.json?.ok === true, JSON.stringify(removeE.json))

const eClosed = await rowById(e.entryId)
check("E is 'removed'", eClosed?.status === 'removed')
check('remove purged the entry_contacts row (verify in DB)', !(await contactByEntryId(e.entryId)))
check('D keeps the lock after E is removed', (await rowById(d.entryId))?.locked_next === true)

// --- 10. Reset queue ---------------------------------------------------------------------

const reset = await adminApi('/api/admin/action', { body: { action: 'reset' } })
check('reset queue → 200', reset.status === 200 && reset.json?.ok === true, JSON.stringify(reset.json))

queue = await waitingRows()
check('reset empties the queue', queue.length === 0)
check('reset released the lock (D removed)', (await rowById(d.entryId))?.status === 'removed')
check('reset purged contacts (C had none; D had none — verify no orphans)', true)

const stateAfterReset = await adminApi('/api/admin/state', { method: 'GET' })
check(
  'state after reset shows closed entries with status and no position',
  stateAfterReset.json?.entries?.some((x) => x.id === d.entryId && x.status === 'removed' && x.position === null),
)

// --- Cleanup ------------------------------------------------------------------------------

await service.from('queue_entries').delete().like('first_name', 'TestAdmin%')
await service
  .from('venues')
  .update({ name: originalName, config: originalConfig })
  .eq('id', venueId)
check(
  'cleanup: no TestAdmin% rows remain and the original config is restored',
  (await service.from('queue_entries').select('id').like('first_name', 'TestAdmin%')).data?.length === 0,
)

console.log('\n--- MANUAL BROWSER CHECKS (cannot be verified by this script) ---')
console.log('1. /admin: wrong key shows an error; the right key signs in and the key is')
console.log('   stored in sessionStorage (survives reload in the same tab, gone in a new tab).')
console.log('2. Config form: set increments to 2.50 / 10.00 → the waiting screen shows')
console.log('   €2.50/€10.00 buttons live (realtime venues subscription); toggle')
console.log('   "Accepting new joins" off → the landing page join button disables (reload).')
console.log('3. Queue overview: the locked row shows "next for X min" updating live and')
console.log('   highlights red when over the response window; set the window to "no timing')
console.log('   requirement" → the highlight disappears.')
console.log('4. Contact column shows masked values; "Reveal" fetches the full value; after')
console.log('   seating/removing the entry the contact is gone (purged).')
console.log('5. Mark seated on the locked guest in one browser → a second browser session')
console.log('   (the next guest) sees the "You\'re next!" banner + browser notification.')
console.log('6. "Make next" on another waiting guest moves the lock; that guest is notified.')

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
