'use client'

import { useState } from 'react'
import type { AdminAction, AdminEntry, VenueConfig } from '@/lib/types'

/**
 * Queue overview (step 05, deliverables 3 + 4): position, display name,
 * party size, cash bid, joined-at, status, the locked indicator with live
 * elapsed "next for X min" (driven by the panel's 10 s clock) and
 * over-window highlight when elapsed exceeds responseWindowMinutes
 * (advisory only — no automatic action, MASTER.md §7), the accepted
 * indicator, and the masked contact with click-to-reveal (the full value is
 * fetched server-side from /api/admin/contact, never shipped ahead of time).
 * Per-row actions: mark seated, remove, skip next, manual lock (simple
 * mode); all go through POST /api/admin/action.
 */

interface AdminQueueTableProps {
  entries: AdminEntry[]
  config: VenueConfig
  now: Date
  adminKey: string
  /** "<action>:<entryId>" of the in-flight action, null when idle. */
  pending: string | null
  onAction: (action: AdminAction, entryId?: string) => Promise<void>
}

interface RevealedContact {
  email: string | null
  phone: string | null
}

/** Format integer cents as euros at render time (MASTER.md §14.2). */
function formatEuros(cents: number): string {
  return `€${(cents / 100).toFixed(2)}`
}

/** Format an ISO UTC timestamp as local HH:MM at render time (§14.3). */
function formatJoinedAt(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Whole minutes since locked_at, clamped at 0. */
function elapsedMinutes(lockedAt: string, now: Date): number {
  return Math.max(
    0,
    Math.floor((now.getTime() - new Date(lockedAt).getTime()) / 60_000),
  )
}

const statusStyles: Record<AdminEntry['status'], string> = {
  waiting: 'text-zinc-700 dark:text-zinc-300',
  seated: 'text-green-600 dark:text-green-400',
  left: 'text-zinc-500',
  removed: 'text-red-600 dark:text-red-400',
}

export function AdminQueueTable({
  entries,
  config,
  now,
  adminKey,
  pending,
  onAction,
}: AdminQueueTableProps) {
  const [revealed, setRevealed] = useState<
    Record<string, RevealedContact | 'loading' | 'error'>
  >({})

  async function revealContact(entryId: string) {
    setRevealed((previous) => ({ ...previous, [entryId]: 'loading' }))
    try {
      const response = await fetch(
        `/api/admin/contact?entryId=${encodeURIComponent(entryId)}`,
        { headers: { Authorization: `Bearer ${adminKey}` } },
      )
      if (!response.ok) {
        setRevealed((previous) => ({ ...previous, [entryId]: 'error' }))
        return
      }
      const data = (await response.json()) as RevealedContact
      setRevealed((previous) => ({ ...previous, [entryId]: data }))
    } catch {
      setRevealed((previous) => ({ ...previous, [entryId]: 'error' }))
    }
  }

  if (entries.length === 0) {
    return (
      <p className="text-sm text-zinc-500">The queue is empty.</p>
    )
  }

  const actionButtonClass =
    'rounded border border-zinc-300 px-2 py-1 text-xs font-medium hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800'

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
            <th className="py-2 pr-3 font-medium">#</th>
            <th className="py-2 pr-3 font-medium">Name</th>
            <th className="py-2 pr-3 font-medium">Party</th>
            <th className="py-2 pr-3 font-medium">Bid</th>
            <th className="py-2 pr-3 font-medium">Joined</th>
            <th className="py-2 pr-3 font-medium">Status</th>
            <th className="py-2 pr-3 font-medium">Next</th>
            <th className="py-2 pr-3 font-medium">Contact</th>
            <th className="py-2 font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const isWaiting = entry.status === 'waiting'
            const elapsed =
              entry.locked_next && entry.locked_at
                ? elapsedMinutes(entry.locked_at, now)
                : null
            const overWindow =
              elapsed !== null &&
              config.responseWindowMinutes !== null &&
              elapsed > config.responseWindowMinutes
            const revealState = revealed[entry.id]
            const hasContact =
              entry.contact.email !== null || entry.contact.phone !== null

            return (
              <tr
                key={entry.id}
                className={`border-b border-zinc-100 align-top dark:border-zinc-900 ${
                  overWindow ? 'bg-red-50 dark:bg-red-950/40' : ''
                }`}
              >
                <td className="py-2 pr-3 tabular-nums text-zinc-500">
                  {entry.position ?? '—'}
                </td>
                <td className="py-2 pr-3 font-medium text-black dark:text-zinc-50">
                  {entry.display_name}
                </td>
                <td className="py-2 pr-3">{entry.party_size}</td>
                <td className="py-2 pr-3 font-medium text-green-600 dark:text-green-400">
                  {formatEuros(entry.cash_bid_cents)}
                </td>
                <td className="py-2 pr-3 text-zinc-500">
                  {formatJoinedAt(entry.joined_at)}
                </td>
                <td
                  className={`py-2 pr-3 ${statusStyles[entry.status]}`}
                >
                  {entry.status}
                </td>
                <td className="py-2 pr-3">
                  {entry.locked_next && elapsed !== null ? (
                    <div className="flex flex-col gap-0.5">
                      <span
                        className={
                          overWindow
                            ? 'font-semibold text-red-600 dark:text-red-400'
                            : 'font-medium text-amber-600 dark:text-amber-400'
                        }
                      >
                        🔒 next for {elapsed} min
                        {overWindow ? ' — over window' : ''}
                      </span>
                      {entry.accepted_at && (
                        <span className="text-xs text-green-600 dark:text-green-400">
                          ✓ accepted
                        </span>
                      )}
                    </div>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="py-2 pr-3 text-xs">
                  {revealState && revealState !== 'loading' && revealState !== 'error' ? (
                    <div className="flex flex-col">
                      <span>{revealState.email ?? '—'}</span>
                      <span>{revealState.phone ?? '—'}</span>
                    </div>
                  ) : revealState === 'loading' ? (
                    <span className="text-zinc-500">…</span>
                  ) : revealState === 'error' ? (
                    <span className="text-red-600 dark:text-red-400">
                      Could not load
                    </span>
                  ) : hasContact ? (
                    <div className="flex flex-col gap-1">
                      <span>{entry.contact.email ?? '—'}</span>
                      <span>{entry.contact.phone ?? '—'}</span>
                      <button
                        type="button"
                        onClick={() => void revealContact(entry.id)}
                        className="self-start text-zinc-500 underline underline-offset-2 hover:text-zinc-800 dark:hover:text-zinc-200"
                      >
                        Reveal
                      </button>
                    </div>
                  ) : (
                    <span className="text-zinc-400">—</span>
                  )}
                </td>
                <td className="py-2">
                  {isWaiting ? (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={pending !== null}
                        onClick={() => void onAction('seat', entry.id)}
                        className={actionButtonClass}
                      >
                        Mark seated
                      </button>
                      {entry.locked_next ? (
                        <button
                          type="button"
                          disabled={pending !== null}
                          onClick={() => void onAction('skip-next', entry.id)}
                          className={`${actionButtonClass} text-red-600 dark:text-red-400`}
                        >
                          Skip next
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={pending !== null}
                            onClick={() => void onAction('remove', entry.id)}
                            className={`${actionButtonClass} text-red-600 dark:text-red-400`}
                          >
                            Remove
                          </button>
                          {config.venueMode === 'simple' && (
                            <button
                              type="button"
                              disabled={pending !== null}
                              onClick={() => void onAction('lock', entry.id)}
                              className={`${actionButtonClass} text-amber-600 dark:text-amber-400`}
                            >
                              Make next
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  ) : (
                    <span className="text-zinc-400">—</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
