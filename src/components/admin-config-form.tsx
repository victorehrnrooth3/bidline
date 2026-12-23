'use client'

import { useState } from 'react'
import {
  MAX_BID_INCREMENTS,
  adminConfigBodySchema,
  firstIssueMessage,
  formatCentsAsEurosInput,
  parseEurosToCents,
} from '@/lib/config'
import { computeWaitCreditsCents } from '@/lib/ranking'
import type { QueueEntry, Venue, VenueConfig } from '@/lib/types'

/**
 * Config editing (step 05, deliverable 2) — every MASTER.md §11 parameter:
 * venue name, bid increments (add/remove/reorder, euros↔cents, max 6, no
 * duplicates), waiter params, acceptingJoins, venueMode, seatPolicy,
 * responseWindowMinutes (incl. "no timing requirement" = null) and
 * nextMessageTemplate. The form pre-validates with the same zod schema the
 * server enforces (src/lib/config.ts), so invalid input is rejected with a
 * message before and after the request.
 */

interface AdminConfigFormProps {
  venue: Pick<Venue, 'id' | 'name' | 'config'>
  adminKey: string
  onSaved: () => Promise<void>
}

interface ConfigFormState {
  name: string
  /** Euro amounts as typed (e.g. "2.50"); converted to cents on save. */
  increments: string[]
  waiterEnabled: boolean
  gracePeriodMinutes: string
  creditIntervalMinutes: string
  creditAmountEuros: string
  maxCreditsEuros: string
  noCap: boolean
  acceptingJoins: boolean
  venueMode: 'simple' | 'tables'
  seatPolicy: 'rankFirst' | 'bestFit'
  responseWindowMinutes: string
  noResponseWindow: boolean
  nextMessageTemplate: string
}

function stateFromVenue(venue: Pick<Venue, 'name' | 'config'>): ConfigFormState {
  const config = venue.config
  return {
    name: venue.name,
    increments: config.bidIncrementsCents.map(formatCentsAsEurosInput),
    waiterEnabled: config.waiterEnabled,
    gracePeriodMinutes: String(config.gracePeriodMinutes),
    creditIntervalMinutes: String(config.creditIntervalMinutes),
    creditAmountEuros: formatCentsAsEurosInput(config.creditAmountCents),
    maxCreditsEuros:
      config.maxCreditsCents === null
        ? ''
        : formatCentsAsEurosInput(config.maxCreditsCents),
    noCap: config.maxCreditsCents === null,
    acceptingJoins: config.acceptingJoins,
    venueMode: config.venueMode,
    seatPolicy: config.seatPolicy,
    responseWindowMinutes:
      config.responseWindowMinutes === null
        ? ''
        : String(config.responseWindowMinutes),
    noResponseWindow: config.responseWindowMinutes === null,
    nextMessageTemplate: config.nextMessageTemplate,
  }
}

/** Parse an integer text field; NaN when empty/invalid (fails zod). */
function parseIntInput(value: string): number {
  const trimmed = value.trim()
  return trimmed === '' ? NaN : Number(trimmed)
}

/** Sample wait for the live wait-credit preview (step 07, deliverable 5). */
const PREVIEW_WAITED_MINUTES = 45
const PREVIEW_JOINED_AT_MS = Date.parse('2025-01-01T12:00:00.000Z')

/**
 * Live preview line for the wait-credit section (step 07, deliverable 5),
 * computed from the CURRENT form values via the same pure function that
 * ranks the queue (src/lib/ranking.ts). Fixed reference timestamps keep
 * the render deterministic — no wall-clock read during render. Returns
 * null while the form values are not (yet) valid; a disabled waiter gets
 * an explicit note.
 */
function waitCreditPreview(
  form: ConfigFormState,
  baseConfig: VenueConfig,
): string | null {
  if (!form.waiterEnabled) {
    return 'Wait credits are disabled — no credits accrue.'
  }
  const gracePeriodMinutes = parseIntInput(form.gracePeriodMinutes)
  const creditIntervalMinutes = parseIntInput(form.creditIntervalMinutes)
  const creditAmountCents = parseEurosToCents(form.creditAmountEuros)
  const maxCreditsCents = form.noCap
    ? null
    : parseEurosToCents(form.maxCreditsEuros)
  if (
    !Number.isInteger(gracePeriodMinutes) ||
    gracePeriodMinutes < 0 ||
    !Number.isInteger(creditIntervalMinutes) ||
    creditIntervalMinutes < 1 ||
    creditAmountCents === null ||
    (!form.noCap && maxCreditsCents === null)
  ) {
    return null
  }
  const config: VenueConfig = {
    ...baseConfig,
    waiterEnabled: true,
    gracePeriodMinutes,
    creditIntervalMinutes,
    creditAmountCents,
    maxCreditsCents,
  }
  const previewEntry: QueueEntry = {
    id: 'preview',
    venue_id: 'preview',
    first_name: 'Preview',
    display_name: 'Preview',
    party_size: 1,
    cash_bid_cents: 0,
    joined_at: new Date(PREVIEW_JOINED_AT_MS).toISOString(),
    status: 'waiting',
    locked_next: false,
    locked_at: null,
    accepted_at: null,
    assigned_table_id: null,
  }
  const credits = computeWaitCreditsCents(
    previewEntry,
    config,
    new Date(PREVIEW_JOINED_AT_MS + PREVIEW_WAITED_MINUTES * 60_000),
  )
  return `A guest waiting ${PREVIEW_WAITED_MINUTES} minutes would have €${formatCentsAsEurosInput(credits)} in credits.`
}

type BuildResult =
  | { ok: true; data: { name: string; config: VenueConfig } }
  | { ok: false; error: string }

/** Build and validate the PUT /api/admin/config body from the form state. */
function buildBody(form: ConfigFormState): BuildResult {
  const increments = form.increments.map((increment) =>
    parseEurosToCents(increment),
  )
  if (increments.some((cents) => cents === null)) {
    return {
      ok: false,
      error: 'Each bid increment must be a valid euro amount, e.g. 2.50.',
    }
  }

  const creditAmountCents = parseEurosToCents(form.creditAmountEuros)
  if (creditAmountCents === null) {
    return {
      ok: false,
      error: 'Credit amount must be a valid euro amount, e.g. 0.50.',
    }
  }

  let maxCreditsCents: number | null = null
  if (!form.noCap) {
    const parsed = parseEurosToCents(form.maxCreditsEuros)
    if (parsed === null) {
      return {
        ok: false,
        error: 'Max credits must be a valid euro amount, or tick "no cap".',
      }
    }
    maxCreditsCents = parsed
  }

  const parsed = adminConfigBodySchema.safeParse({
    name: form.name,
    config: {
      bidIncrementsCents: increments as number[],
      waiterEnabled: form.waiterEnabled,
      gracePeriodMinutes: parseIntInput(form.gracePeriodMinutes),
      creditIntervalMinutes: parseIntInput(form.creditIntervalMinutes),
      creditAmountCents,
      maxCreditsCents,
      acceptingJoins: form.acceptingJoins,
      venueMode: form.venueMode,
      seatPolicy: form.seatPolicy,
      responseWindowMinutes: form.noResponseWindow
        ? null
        : parseIntInput(form.responseWindowMinutes),
      nextMessageTemplate: form.nextMessageTemplate,
    },
  })

  if (!parsed.success) {
    return { ok: false, error: firstIssueMessage(parsed.error) }
  }
  return { ok: true, data: parsed.data }
}

/** Parse an /api/* JSON error response; null when absent or malformed. */
async function readApiError(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as {
    error?: string
  } | null
  return body?.error ?? null
}

const inputClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-black outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50'
const labelClass =
  'mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300'
const helpClass = 'mt-1 text-xs text-zinc-500'

export function AdminConfigForm({
  venue,
  adminKey,
  onSaved,
}: AdminConfigFormProps) {
  const [form, setForm] = useState<ConfigFormState>(() => stateFromVenue(venue))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  // Step 07, deliverable 5: live preview computed from the current form
  // values (null while they are invalid).
  const creditPreview = waitCreditPreview(form, venue.config)

  function update<K extends keyof ConfigFormState>(
    key: K,
    value: ConfigFormState[K],
  ) {
    setForm((previous) => ({ ...previous, [key]: value }))
    setSaved(false)
  }

  function updateIncrement(index: number, value: string) {
    setForm((previous) => ({
      ...previous,
      increments: previous.increments.map((increment, i) =>
        i === index ? value : increment,
      ),
    }))
    setSaved(false)
  }

  function moveIncrement(index: number, direction: -1 | 1) {
    setForm((previous) => {
      const target = index + direction
      if (target < 0 || target >= previous.increments.length) return previous
      const increments = previous.increments.slice()
      const [moved] = increments.splice(index, 1)
      increments.splice(target, 0, moved)
      return { ...previous, increments }
    })
    setSaved(false)
  }

  function removeIncrement(index: number) {
    setForm((previous) => ({
      ...previous,
      increments: previous.increments.filter((_, i) => i !== index),
    }))
    setSaved(false)
  }

  function addIncrement() {
    setForm((previous) => ({
      ...previous,
      increments: [...previous.increments, '1.00'],
    }))
    setSaved(false)
  }

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaveError(null)
    setSaved(false)

    const result = buildBody(form)
    if (!result.ok) {
      setSaveError(result.error)
      return
    }

    setSaving(true)
    try {
      const response = await fetch('/api/admin/config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminKey}`,
        },
        body: JSON.stringify(result.data),
      })
      if (!response.ok) {
        setSaveError(
          (await readApiError(response)) ?? 'Could not save — please try again.',
        )
        return
      }
      setSaved(true)
      await onSaved()
    } catch {
      setSaveError('Could not save — please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-medium text-black dark:text-zinc-50">
        Configuration
      </h2>

      <form onSubmit={(event) => void handleSave(event)} className="flex flex-col gap-5">
        <div>
          <label htmlFor="venue-name" className={labelClass}>
            Venue name
          </label>
          <input
            id="venue-name"
            type="text"
            required
            maxLength={100}
            value={form.name}
            onChange={(event) => update('name', event.target.value)}
            className={inputClass}
          />
        </div>

        <fieldset>
          <legend className={labelClass}>Bid increments (euros)</legend>
          <div className="flex flex-col gap-2">
            {form.increments.map((increment, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={`Bid increment ${index + 1} in euros`}
                  value={increment}
                  onChange={(event) =>
                    updateIncrement(index, event.target.value)
                  }
                  className={`${inputClass} max-w-32`}
                  placeholder="e.g. 2.50"
                />
                <button
                  type="button"
                  aria-label={`Move increment ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => moveIncrement(index, -1)}
                  className="rounded border border-zinc-300 px-2 py-1 disabled:opacity-40 dark:border-zinc-700"
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move increment ${index + 1} down`}
                  disabled={index === form.increments.length - 1}
                  onClick={() => moveIncrement(index, 1)}
                  className="rounded border border-zinc-300 px-2 py-1 disabled:opacity-40 dark:border-zinc-700"
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove increment ${index + 1}`}
                  disabled={form.increments.length <= 1}
                  onClick={() => removeIncrement(index)}
                  className="rounded border border-zinc-300 px-2 py-1 disabled:opacity-40 dark:border-zinc-700"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addIncrement}
            disabled={form.increments.length >= MAX_BID_INCREMENTS}
            className="mt-2 rounded-lg border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-zinc-700"
          >
            Add increment
          </button>
          <p className={helpClass}>
            Shown as bid buttons on the waiting screen. Positive amounts, at
            most {MAX_BID_INCREMENTS}, no duplicates.
          </p>
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className={labelClass}>Wait credits</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.waiterEnabled}
              onChange={(event) =>
                update('waiterEnabled', event.target.checked)
              }
            />
            Enable wait credits
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="grace-period" className={labelClass}>
                Grace period (minutes)
              </label>
              <input
                id="grace-period"
                type="number"
                min={0}
                step={1}
                value={form.gracePeriodMinutes}
                onChange={(event) =>
                  update('gracePeriodMinutes', event.target.value)
                }
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="credit-interval" className={labelClass}>
                Credit interval (minutes, ≥ 1)
              </label>
              <input
                id="credit-interval"
                type="number"
                min={1}
                step={1}
                value={form.creditIntervalMinutes}
                onChange={(event) =>
                  update('creditIntervalMinutes', event.target.value)
                }
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="credit-amount" className={labelClass}>
                Credit amount (euros)
              </label>
              <input
                id="credit-amount"
                type="text"
                inputMode="decimal"
                value={form.creditAmountEuros}
                onChange={(event) =>
                  update('creditAmountEuros', event.target.value)
                }
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="max-credits" className={labelClass}>
                Max credits (euros)
              </label>
              <input
                id="max-credits"
                type="text"
                inputMode="decimal"
                disabled={form.noCap}
                value={form.maxCreditsEuros}
                onChange={(event) =>
                  update('maxCreditsEuros', event.target.value)
                }
                className={inputClass}
              />
              <label className="mt-1 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.noCap}
                  onChange={(event) => update('noCap', event.target.checked)}
                />
                No cap
              </label>
            </div>
          </div>
          <p className={helpClass}>
            Credits accrue automatically while guests wait and count toward
            their queue position (MASTER.md §6). Config changes apply
            retroactively.
          </p>
          {/* Step 07, deliverable 5: live preview from the current form
              values, e.g. "A guest waiting 45 minutes would have €1.00 in
              credits." */}
          {creditPreview && <p className={helpClass}>{creditPreview}</p>}
        </fieldset>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.acceptingJoins}
            onChange={(event) =>
              update('acceptingJoins', event.target.checked)
            }
          />
          Accepting new joins
        </label>

        <fieldset>
          <legend className={labelClass}>Venue mode</legend>
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="venue-mode"
                checked={form.venueMode === 'simple'}
                onChange={() => update('venueMode', 'simple')}
              />
              Simple
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="venue-mode"
                checked={form.venueMode === 'tables'}
                onChange={() => update('venueMode', 'tables')}
              />
              Tables
            </label>
          </div>
          <p className={helpClass}>
            Tables-mode UI arrives in step 08; the setting is stored now.
          </p>
        </fieldset>

        <fieldset>
          <legend className={labelClass}>Seat policy (tables mode)</legend>
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="seat-policy"
                checked={form.seatPolicy === 'bestFit'}
                onChange={() => update('seatPolicy', 'bestFit')}
              />
              Best fit (default)
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="seat-policy"
                checked={form.seatPolicy === 'rankFirst'}
                onChange={() => update('seatPolicy', 'rankFirst')}
              />
              Rank first
            </label>
          </div>
          <p className={helpClass}>Used from step 08.</p>
        </fieldset>

        <div>
          <label htmlFor="response-window" className={labelClass}>
            Response window (minutes, advisory)
          </label>
          <input
            id="response-window"
            type="number"
            min={0}
            step={1}
            disabled={form.noResponseWindow}
            value={form.responseWindowMinutes}
            onChange={(event) =>
              update('responseWindowMinutes', event.target.value)
            }
            className={inputClass}
          />
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.noResponseWindow}
              onChange={(event) =>
                update('noResponseWindow', event.target.checked)
              }
            />
            No timing requirement
          </label>
          <p className={helpClass}>
            Advisory only — the admin sees an over-window highlight; nothing
            automatic happens (MASTER.md §7).
          </p>
        </div>

        <div>
          <label htmlFor="message-template" className={labelClass}>
            Next-message template
          </label>
          <input
            id="message-template"
            type="text"
            required
            value={form.nextMessageTemplate}
            onChange={(event) =>
              update('nextMessageTemplate', event.target.value)
            }
            className={inputClass}
          />
          <p className={helpClass}>
            {'Use {{minutes}} where the response window should appear; it'}
            renders empty when there is no timing requirement. Used by the
            notification outbox from step 06.
          </p>
        </div>

        {saveError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {saveError}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm text-green-600 dark:text-green-400">
            Saved — guest pages update automatically.
          </p>
        )}

        <button
          type="submit"
          disabled={saving}
          className="self-start rounded-lg bg-black px-4 py-2 font-medium text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-black"
        >
          {saving ? 'Saving…' : 'Save configuration'}
        </button>
      </form>
    </section>
  )
}
