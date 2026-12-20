'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { validateFirstName } from '@/lib/names'

/** localStorage key for the guest's own entry id (MASTER.md §7/§8). */
export const ENTRY_ID_STORAGE_KEY = 'bidline_entry_id'

const PARTY_SIZE_MIN = 1
const PARTY_SIZE_MAX = 20

interface JoinFormProps {
  venueId: string
  acceptingJoins: boolean
}

/**
 * Join form (step 02, deliverable 5; step 04 refactor): first name
 * (required), party-size stepper (required, 1–20, default 2), optional
 * email/phone. On join it generates the entry id client-side, POSTs to
 * /api/join (which calls the join_queue RPC server-side — the display name
 * is computed server-side — and then runs the next-lock refresh in-process,
 * step 04 deliverables 2–3), stores the id in localStorage and routes to
 * /waiting. Contact data is written only via that RPC — never read back.
 */
export function JoinForm({ venueId, acceptingJoins }: JoinFormProps) {
  const router = useRouter()
  const [firstName, setFirstName] = useState('')
  const [partySize, setPartySize] = useState(2)
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    const nameCheck = validateFirstName(firstName)
    if (!nameCheck.ok) {
      setError(nameCheck.error)
      return
    }
    if (
      !Number.isInteger(partySize) ||
      partySize < PARTY_SIZE_MIN ||
      partySize > PARTY_SIZE_MAX
    ) {
      setError('Party size must be a whole number between 1 and 20.')
      return
    }

    setSubmitting(true)
    try {
      const entryId = crypto.randomUUID()
      const response = await fetch('/api/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entryId,
          venueId,
          firstName: nameCheck.name,
          partySize,
          email: email.trim() === '' ? null : email.trim(),
          phone: phone.trim() === '' ? null : phone.trim(),
        }),
      })
      const result = (await response.json().catch(() => null)) as {
        error?: string
      } | null

      if (!response.ok) {
        setError(result?.error ?? 'Could not join the queue — please try again.')
        return
      }

      localStorage.setItem(ENTRY_ID_STORAGE_KEY, entryId)
      router.push('/waiting')
    } catch {
      setError('Could not join the queue — please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const inputClass =
    'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-black outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50'
  const labelClass =
    'mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300'

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div>
        <label htmlFor="first-name" className={labelClass}>
          First name <span aria-hidden="true">*</span>
        </label>
        <input
          id="first-name"
          type="text"
          required
          maxLength={30}
          autoComplete="given-name"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
          className={inputClass}
          placeholder="e.g. Anna"
        />
      </div>

      <div>
        <span id="party-size-label" className={labelClass}>
          Party size <span aria-hidden="true">*</span>
        </span>
        <div
          role="group"
          aria-labelledby="party-size-label"
          className="flex items-center gap-3"
        >
          <button
            type="button"
            aria-label="Decrease party size"
            disabled={partySize <= PARTY_SIZE_MIN}
            onClick={() => setPartySize((s) => Math.max(PARTY_SIZE_MIN, s - 1))}
            className="h-10 w-10 rounded-lg border border-zinc-300 text-xl disabled:opacity-40 dark:border-zinc-700"
          >
            −
          </button>
          <output
            aria-live="polite"
            className="w-16 text-center text-lg font-medium tabular-nums"
          >
            {partySize}
          </output>
          <button
            type="button"
            aria-label="Increase party size"
            disabled={partySize >= PARTY_SIZE_MAX}
            onClick={() => setPartySize((s) => Math.min(PARTY_SIZE_MAX, s + 1))}
            className="h-10 w-10 rounded-lg border border-zinc-300 text-xl disabled:opacity-40 dark:border-zinc-700"
          >
            +
          </button>
          <span className="text-sm text-zinc-500">
            {partySize === 1 ? 'person' : 'people'}
          </span>
        </div>
      </div>

      <div>
        <label htmlFor="email" className={labelClass}>
          Email <span className="font-normal text-zinc-500">(optional)</span>
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={inputClass}
          placeholder="you@example.com"
        />
      </div>

      <div>
        <label htmlFor="phone" className={labelClass}>
          Phone <span className="font-normal text-zinc-500">(optional)</span>
        </label>
        <input
          id="phone"
          type="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className={inputClass}
          placeholder="+32 470 12 34 56"
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {acceptingJoins ? (
        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-black px-4 py-3 font-medium text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-black"
        >
          {submitting ? 'Joining…' : 'Join the queue'}
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          <button
            type="submit"
            disabled
            className="rounded-lg bg-black px-4 py-3 font-medium text-white opacity-50 dark:bg-zinc-50 dark:text-black"
          >
            Join the queue
          </button>
          <p className="text-center text-sm text-zinc-500">
            The queue is not accepting new guests right now — please check
            back soon.
          </p>
        </div>
      )}
    </form>
  )
}
