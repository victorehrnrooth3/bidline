// Step 01 acceptance verification (read-only) against the configured Supabase
// project. Usage: node scripts/verify-step01.mjs
// Reads NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY from .env.local
// and checks: seed data, anon read access, and anon denial on PII tables.

import { createClient } from '@supabase/supabase-js'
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

// 1. Seed: venue "Demo Bistro" with MASTER.md §11 defaults.
const { data: venues, error: vErr } = await supabase.from('venues').select('name, config')
check('anon can read venues', !vErr, vErr?.message)
const demo = (venues ?? []).find((v) => v.name === 'Demo Bistro')
check('seed: Demo Bistro exists', !!demo)
const cfg = demo?.config ?? {}
const expectedCfg = {
  bidIncrementsCents: [100, 200, 500],
  waiterEnabled: false,
  gracePeriodMinutes: 20,
  creditIntervalMinutes: 10,
  creditAmountCents: 50,
  maxCreditsCents: 300,
  acceptingJoins: true,
  venueMode: 'simple',
  seatPolicy: 'bestFit',
  responseWindowMinutes: 10,
}
for (const [k, v] of Object.entries(expectedCfg)) {
  check(`config.${k} = ${JSON.stringify(v)}`, JSON.stringify(cfg[k]) === JSON.stringify(v), `got ${JSON.stringify(cfg[k])}`)
}
check(
  'config.nextMessageTemplate contains {{minutes}}',
  typeof cfg.nextMessageTemplate === 'string' && cfg.nextMessageTemplate.includes('{{minutes}}'),
)

// 2. Seed: the four demo tables.
const { data: tables, error: tErr } = await supabase.from('tables').select('label, capacity, status')
check('anon can read tables', !tErr, tErr?.message)
const expectedTables = [
  ['Window', 2, 'free'],
  ['Patio', 4, 'free'],
  ['Main', 6, 'free'],
  ['Bar', 2, 'occupied'],
]
for (const [label, capacity, status] of expectedTables) {
  const t = (tables ?? []).find((x) => x.label === label)
  check(
    `table ${label} (cap ${capacity}, ${status})`,
    !!t && t.capacity === capacity && t.status === status,
    t ? `got cap ${t.capacity}, status ${t.status}` : 'missing',
  )
}

// 3. Anon can read queue_entries.
const { error: qErr } = await supabase.from('queue_entries').select('*')
check('anon can read queue_entries', !qErr, qErr?.message)

// 4. Anon gets nothing from entry_contacts / notification_outbox
//    (permission error or zero rows both satisfy "gets nothing").
for (const table of ['entry_contacts', 'notification_outbox']) {
  const { data, error } = await supabase.from(table).select('*')
  const nothing = !!error || (Array.isArray(data) && data.length === 0)
  check(`anon gets nothing from ${table}`, nothing, error?.message ?? `returned ${data?.length ?? 0} row(s)`)
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
