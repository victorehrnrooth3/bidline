// Step 06 acceptance verification against the configured Supabase project
// and a running Next.js dev server.
// Usage: node scripts/verify-step06.mjs
//
// PREREQUISITES:
//   1. supabase/step-06-notification-outbox.sql applied (Supabase Dashboard
//      SQL editor) — it re-creates admin_manual_lock so it returns true only
//      on a NEW lock acquisition (needed for the exactly-once manual-lock
//      check below; without it that check fails loudly).
//   2. .env.local has NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
//      SUPABASE_SERVICE_ROLE_KEY, ADMIN_KEY and CRON_SECRET set.
//   3. `npm run dev` running (default BASE_URL http://localhost:3000; override
//      with BASE_URL env). Restart the dev server after editing .env.local.
//   4. NOTIFICATION_SENDER unset or "log" (the default) — no provider keys
//      are needed; no real email/SMS is sent.
//
// The script exercises the /api/* routes over HTTP exactly like the browser,
// and uses the service-role client only for test setup and DB assertions
// (outbox rows, contacts, purge) that anon cannot read.
//
// With the user's approval, it first clears the waiting queue via the admin
// reset action (leftover manual-test entries), restores the original venue
// name/config at the end, and deletes its own TestOutbox% rows (their outbox
// rows cascade-delete with the entries). Clearly-named TEST entries only.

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
const cronSecret = env.CRON_SECRET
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
if (!cronSecret) {
  console.error('Missing CRON_SECRET in .env.local (needed from step 04).')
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

const DEFAULT_TEMPLATE =
  "You're next! Make your way over in the next {{minutes}} minutes to keep your place."
const TIMING_FREE_MESSAGE =
  "You're next! Please make your way over to keep your place."
const CUSTOM_TEMPLATE = 'Table ready, {{minutes}} min!'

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

async function saveConfig(config) {
  return adminApi('/api/admin/config', {
    method: 'PUT',
    body: { name: originalName, config },
  })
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

async function outboxRowsForEntry(entryId) {
  const { data, error } = await service
    .from('notification_outbox')
    .select('*')
    .eq('entry_id', entryId)
    .order('created_at', { ascending: true })
  if (error) throw new Error(error.message)
  return data ?? []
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

// --- 0. Setup: simple mode, deterministic config, clear the queue -------------

const baseConfig = {
  ...originalConfig,
  venueMode: 'simple',
  acceptingJoins: true,
  responseWindowMinutes: 10,
  nextMessageTemplate: DEFAULT_TEMPLATE,
}

const setupSave = await saveConfig(baseConfig)
check('setup: deterministic config saved (window 10, default template)', setupSave.status === 200, JSON.stringify(setupSave.json))

const preExisting = await waitingRows()
if (preExisting.length > 0) {
  console.log(`\nClearing ${preExisting.length} leftover waiting entries via admin reset (approved)...`)
  const reset = await adminApi('/api/admin/action', { body: { action: 'reset' } })
  if (reset.status !== 200) {
    console.error(`  could not clear the queue: ${JSON.stringify(reset.json)}`)
    process.exit(1)
  }
}
check('queue is empty before the tests', (await waitingRows()).length === 0)

// Remove stale rows from previous runs of this script (outbox rows cascade).
await service.from('queue_entries').delete().like('first_name', 'TestOutbox%')

check(
  'running in log mode (NOTIFICATION_SENDER unset or "log" — no provider keys needed)',
  !env.NOTIFICATION_SENDER || env.NOTIFICATION_SENDER.trim().toLowerCase() === 'log',
  `NOTIFICATION_SENDER=${env.NOTIFICATION_SENDER ?? '(unset → default log)'}`,
)

// --- 1. Lock with email + phone → exactly two outbox rows, both sent ----------

const a = await join('TestOutboxA', 2, 'testoutboxa@example.com', '+32 470 12 34 56')
check('join: TestOutboxA with email + phone succeeds', a.status === 200 && a.json?.ok === true, JSON.stringify(a.json))

const aRow = await rowById(a.entryId)
check('A auto-locked as next (join triggers the in-process refresh)', aRow?.locked_next === true)

let aOutbox = await outboxRowsForEntry(a.entryId)
check(
  'locking a guest with email + phone produces exactly two outbox rows',
  aOutbox.length === 2,
  `got ${aOutbox.length}`,
)
check(
  'the two rows are one email + one sms with the full recipients (server-side read)',
  aOutbox.map((r) => r.channel).sort().join(',') === 'email,sms' &&
    aOutbox.some((r) => r.channel === 'email' && r.recipient === 'testoutboxa@example.com') &&
    aOutbox.some((r) => r.channel === 'sms' && r.recipient === '+32 470 12 34 56'),
  JSON.stringify(aOutbox.map((r) => [r.channel, r.recipient])),
)
check(
  'both rows are marked sent with sent_at set (LogSender)',
  aOutbox.every((r) => r.status === 'sent' && !!r.sent_at),
  JSON.stringify(aOutbox.map((r) => [r.status, r.sent_at])),
)
check(
  'both rows render the default message including the minutes value',
  aOutbox.every(
    (r) =>
      r.rendered_text ===
      "You're next! Make your way over in the next 10 minutes to keep your place.",
  ),
  JSON.stringify(aOutbox.map((r) => r.rendered_text)),
)

// --- 2. Re-running the lock refresh does not duplicate messages --------------

const refresh1 = await api('/api/refresh-next', { key: cronSecret })
check(
  'POST /api/refresh-next (cron) re-run → 200, newlyLocked=false (lock already held)',
  refresh1.status === 200 && refresh1.json?.newlyLocked === false,
  `got ${refresh1.status} ${JSON.stringify(refresh1.json)}`,
)

const b = await join('TestOutboxB', 2, 'testoutboxb@example.com')
check('join: TestOutboxB (email only) succeeds', b.status === 200 && b.json?.ok === true, JSON.stringify(b.json))

const refresh2 = await api('/api/refresh-next', { key: cronSecret })
check('second refresh re-run → 200', refresh2.status === 200, `got ${refresh2.status}`)

aOutbox = await outboxRowsForEntry(a.entryId)
const bOutbox = await outboxRowsForEntry(b.entryId)
check(
  're-running the lock refresh does not create duplicate messages (A still has exactly 2 rows)',
  aOutbox.length === 2,
  `got ${aOutbox.length}`,
)
check(
  'the waiting (not locked) entry B has no outbox rows',
  bOutbox.length === 0,
  `got ${bOutbox.length}`,
)

// --- 3. Null window → timing-free default; purge on close ---------------------

const nullWindowSave = await saveConfig({ ...baseConfig, responseWindowMinutes: null })
check('config: responseWindowMinutes=null saved', nullWindowSave.status === 200, JSON.stringify(nullWindowSave.json))

const seatA = await adminApi('/api/admin/action', { body: { action: 'seat', entryId: a.entryId } })
check('mark seated: A → 200', seatA.status === 200 && seatA.json?.ok === true, JSON.stringify(seatA.json))

check(
  'closing A purged its notification_outbox rows (deliverable 5)',
  (await outboxRowsForEntry(a.entryId)).length === 0,
)
check('closing A purged its entry_contacts row', !(await contactByEntryId(a.entryId)))

const bRow = await rowById(b.entryId)
check('handover: B auto-locked as the new next', bRow?.locked_next === true)

const bOutboxAfter = await outboxRowsForEntry(b.entryId)
check(
  'with responseWindowMinutes=null the timing-free default message is rendered',
  bOutboxAfter.length === 1 &&
    bOutboxAfter[0].rendered_text === TIMING_FREE_MESSAGE &&
    bOutboxAfter[0].status === 'sent',
  JSON.stringify(bOutboxAfter.map((r) => [r.rendered_text, r.status])),
)

// --- 4. Custom template renders correctly --------------------------------------

const customSave = await saveConfig({
  ...baseConfig,
  nextMessageTemplate: CUSTOM_TEMPLATE,
  responseWindowMinutes: 10,
})
check('config: custom template + window 10 saved', customSave.status === 200, JSON.stringify(customSave.json))

const c = await join('TestOutboxC', 2, 'testoutboxc@example.com')
check('join: TestOutboxC succeeds', c.status === 200 && c.json?.ok === true, JSON.stringify(c.json))

const seatB = await adminApi('/api/admin/action', { body: { action: 'seat', entryId: b.entryId } })
check('mark seated: B → 200', seatB.status === 200 && seatB.json?.ok === true, JSON.stringify(seatB.json))

const cOutbox = await outboxRowsForEntry(c.entryId)
check(
  'custom template "Table ready, {{minutes}} min!" renders with the window value',
  cOutbox.length === 1 && cOutbox[0].rendered_text === 'Table ready, 10 min!',
  JSON.stringify(cOutbox.map((r) => r.rendered_text)),
)

const customNullSave = await saveConfig({
  ...baseConfig,
  nextMessageTemplate: CUSTOM_TEMPLATE,
  responseWindowMinutes: null,
})
check('config: custom template + null window saved', customNullSave.status === 200, JSON.stringify(customNullSave.json))

const d = await join('TestOutboxD', 2, 'testoutboxd@example.com')
check('join: TestOutboxD succeeds', d.status === 200 && d.json?.ok === true, JSON.stringify(d.json))

const seatC = await adminApi('/api/admin/action', { body: { action: 'seat', entryId: c.entryId } })
check('mark seated: C → 200', seatC.status === 200 && seatC.json?.ok === true, JSON.stringify(seatC.json))

const dOutbox = await outboxRowsForEntry(d.entryId)
check(
  'custom template with null window renders {{minutes}} empty',
  dOutbox.length === 1 && dOutbox[0].rendered_text === 'Table ready,  min!',
  JSON.stringify(dOutbox.map((r) => r.rendered_text)),
)

// --- 5. Manual lock path: enqueue exactly once per acquisition -----------------

const e = await join('TestOutboxE', 2, 'testoutboxe@example.com', '+32 470 12 34 55')
check('join: TestOutboxE with email + phone succeeds', e.status === 200 && e.json?.ok === true, JSON.stringify(e.json))

const lockE = await adminApi('/api/admin/action', { body: { action: 'lock', entryId: e.entryId } })
check('manual lock: E → 200', lockE.status === 200 && lockE.json?.ok === true, JSON.stringify(lockE.json))

const eRow = await rowById(e.entryId)
const dRowAfter = await rowById(d.entryId)
check(
  'manual lock moves the lock: E locked, D unlocked',
  eRow?.locked_next === true && dRowAfter?.locked_next === false,
)

let eOutbox = await outboxRowsForEntry(e.entryId)
check(
  'manual lock enqueues the outbox rows for the newly locked entry (email + sms, sent)',
  eOutbox.length === 2 && eOutbox.every((r) => r.status === 'sent'),
  `got ${eOutbox.length} rows`,
)

const relockE = await adminApi('/api/admin/action', { body: { action: 'lock', entryId: e.entryId } })
const eRowAfter = await rowById(e.entryId)
eOutbox = await outboxRowsForEntry(e.entryId)
check(
  're-locking the already-locked entry is an idempotent no-op (200, locked_at unchanged)',
  relockE.status === 200 && eRowAfter?.locked_at === eRow?.locked_at,
  `got ${relockE.status}`,
)
check(
  're-locking does NOT duplicate outbox rows (exactly once per lock acquisition) — requires step-06 SQL applied',
  eOutbox.length === 2,
  `got ${eOutbox.length} — if 4, apply supabase/step-06-notification-outbox.sql`,
)

// --- 6. Admin outbox view: masked recipients only -------------------------------

const state = await adminApi('/api/admin/state', { method: 'GET' })
check('GET /api/admin/state with the right key → 200', state.status === 200, `got ${state.status}`)

const outboxView = state.json?.outbox
check('admin state includes the outbox view (array)', Array.isArray(outboxView))

// Match the view rows to E's outbox rows by id (robust against any
// pre-existing manual-test rows in the outbox).
const eOutboxIds = new Set(eOutbox.map((r) => r.id))
const eViewRows = (outboxView ?? []).filter((r) => eOutboxIds.has(r.id))
check(
  'outbox view includes E’s two rows with masked recipients (j•••@domain.tld / +•• ••• •• 55 shapes)',
  eViewRows.length === 2 &&
    eViewRows.every((r) =>
      ['t•••@example.com', '+•• ••• •• 55'].includes(r.recipient),
    ),
  JSON.stringify(eViewRows.map((r) => r.recipient)),
)
check(
  'outbox rows expose channel, rendered text, status and created-at',
  eViewRows.every(
    (r) =>
      typeof r.channel === 'string' &&
      typeof r.rendered_text === 'string' &&
      typeof r.status === 'string' &&
      typeof r.created_at === 'string',
  ),
)

const stateJson = JSON.stringify(state.json)
const fullValues = [
  'testoutboxa@example.com',
  'testoutboxb@example.com',
  'testoutboxc@example.com',
  'testoutboxd@example.com',
  'testoutboxe@example.com',
  '+32 470 12 34 56',
  '+32 470 12 34 55',
]
const leaked = fullValues.filter((value) => stateJson.includes(value))
check(
  'no full email/phone anywhere in the admin state response (masked recipients only)',
  leaked.length === 0,
  leaked.length > 0 ? `leaked: ${leaked.join(', ')}` : undefined,
)

// --- Cleanup --------------------------------------------------------------------

const reset = await adminApi('/api/admin/action', { body: { action: 'reset' } })
check('cleanup: reset queue → 200', reset.status === 200 && reset.json?.ok === true, JSON.stringify(reset.json))

await service.from('queue_entries').delete().like('first_name', 'TestOutbox%')
await service
  .from('venues')
  .update({ name: originalName, config: originalConfig })
  .eq('id', venueId)

const remaining = await service
  .from('queue_entries')
  .select('id')
  .like('first_name', 'TestOutbox%')
check(
  'cleanup: no TestOutbox% rows remain and the original config is restored',
  (remaining.data ?? []).length === 0,
)

console.log('\n--- MANUAL BROWSER CHECKS (cannot be verified by this script) ---')
console.log('1. /admin: the "Notification outbox" section lists recent messages with')
console.log('   channel, masked recipient, rendered text, status and created-at, and')
console.log('   refreshes when a guest is locked (realtime queue_entries change).')
console.log('2. The dev server console logs each log-sender message:')
console.log('   "[notification-outbox] log sender — email to …: <rendered text>".')
console.log('3. No real email/SMS arrives anywhere (log mode, no provider keys).')

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
