// Step 02 acceptance verification against the configured Supabase project.
// Usage: node scripts/verify-step02.mjs
//
// PREREQUISITE: supabase/step-02-join-queue.sql must have been applied
// (Supabase Dashboard SQL editor). Reads NEXT_PUBLIC_SUPABASE_URL /
// NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY from .env.local and exercises the
// join_queue RPC end-to-end with the anon key, exactly like the browser.
//
// Creates three clearly-named TEST entries and prints the cleanup SQL at
// the end (anon cannot delete rows; paste the statement in the SQL editor).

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
  .select('id, name')
  .limit(1)
  .maybeSingle()
check('anon can read the venue', !vErr && !!venue, vErr?.message)
if (!venue) process.exit(1)

const createdIds = []

async function join(firstName, partySize, email = null, phone = null) {
  const entryId = randomUUID()
  const { error } = await supabase.rpc('join_queue', {
    p_entry_id: entryId,
    p_venue_id: venue.id,
    p_first_name: firstName,
    p_party_size: partySize,
    p_email: email,
    p_phone: phone,
  })
  if (!error) createdIds.push(entryId)
  return { entryId, error }
}

// --- 1. Valid joins, incl. duplicate-name disambiguation -------------------

const j1 = await join('TestAnna', 2)
check('join: first "TestAnna" succeeds', !j1.error, j1.error?.message)

const j2 = await join('testanna', 4, 'testanna@example.com', '+32 470 12 34 56')
check('join: second, lowercase "testanna" with email+phone succeeds', !j2.error, j2.error?.message)

const j3 = await join('TestAnna', 3)
check('join: third "TestAnna" succeeds', !j3.error, j3.error?.message)

// --- 2. Invalid joins are rejected -----------------------------------------

const badParty0 = await join('TestBob', 0)
check('reject: party size 0', !!badParty0.error, badParty0.error?.message)

const badParty21 = await join('TestBob', 21)
check('reject: party size 21', !!badParty21.error, badParty21.error?.message)

const badPartyFloat = await join('TestBob', 2.5)
check('reject: non-integer party size 2.5', !!badPartyFloat.error, badPartyFloat.error?.message)

const badNameEmpty = await join('   ', 2)
check('reject: empty/whitespace first name', !!badNameEmpty.error, badNameEmpty.error?.message)

const badNameLong = await join('A'.repeat(31), 2)
check('reject: 31-char first name', !!badNameLong.error, badNameLong.error?.message)

const badEmail = await join('TestBob', 2, 'not-an-email')
check('reject: malformed email', !!badEmail.error, badEmail.error?.message)

const badPhone = await join('TestBob', 2, null, 'abc')
check('reject: malformed phone', !!badPhone.error, badPhone.error?.message)

// --- 3. Queue state as the browser sees it ---------------------------------

const { data: queue, error: qErr } = await supabase
  .from('queue_entries')
  .select('*')
  .eq('venue_id', venue.id)
  .eq('status', 'waiting')
  .in('id', createdIds)
check('anon can read queue_entries', !qErr, qErr?.message)

const byId = new Map((queue ?? []).map((e) => [e.id, e]))
check('exactly the 3 valid joins exist (rejected joins wrote nothing)',
  (queue ?? []).length === 3, `got ${(queue ?? []).length} rows`)

check('display name 1: "TestAnna"',
  byId.get(j1.entryId)?.display_name === 'TestAnna',
  `got ${JSON.stringify(byId.get(j1.entryId)?.display_name)}`)
check('display name 2: case-insensitive collision → "testanna (2)"',
  byId.get(j2.entryId)?.display_name === 'testanna (2)',
  `got ${JSON.stringify(byId.get(j2.entryId)?.display_name)}`)
check('display name 3: → "TestAnna (3)"',
  byId.get(j3.entryId)?.display_name === 'TestAnna (3)',
  `got ${JSON.stringify(byId.get(j3.entryId)?.display_name)}`)

check('party sizes stored (2, 4, 3)',
  byId.get(j1.entryId)?.party_size === 2 &&
  byId.get(j2.entryId)?.party_size === 4 &&
  byId.get(j3.entryId)?.party_size === 3)

// Ranking per MASTER.md §4 with all-zero bids: joined-at ascending.
const rankedIds = (queue ?? [])
  .slice()
  .sort((a, b) => (a.joined_at < b.joined_at ? -1 : 1))
  .map((e) => e.id)
check('queue order = join order (equal bids → joined-at asc)',
  JSON.stringify(rankedIds) === JSON.stringify([j1.entryId, j2.entryId, j3.entryId]))

// --- 4. Contact data isolation ----------------------------------------------

const { data: contacts, error: cErr } = await supabase
  .from('entry_contacts')
  .select('*')
const nothingContacts = !!cErr || (Array.isArray(contacts) && contacts.length === 0)
check('anon gets nothing from entry_contacts', nothingContacts, cErr?.message ?? `returned ${contacts?.length ?? 0} row(s)`)

// The queue payload must not contain contact columns.
const sample = (queue ?? [])[0] ?? {}
check('queue_entries payload has no email/phone columns',
  !('email' in sample) && !('phone' in sample))

// --- Cleanup ----------------------------------------------------------------

console.log('\n--- CLEANUP ---')
console.log('Anon cannot delete rows. Paste this in the Supabase SQL editor\nto remove the test entries (cascades to entry_contacts):\n')
console.log(`delete from public.queue_entries where id in (${createdIds.map((id) => `'${id}'`).join(', ')});`)

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
