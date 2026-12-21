'use client'

import { useCallback, useEffect, useState } from 'react'
import { createBrowserSupabaseClient } from '@/lib/supabase'
import type { AdminAction, AdminState } from '@/lib/types'
import { AdminConfigForm } from './admin-config-form'
import { AdminOutbox } from './admin-outbox'
import { AdminQueueTable } from './admin-queue-table'

/**
 * sessionStorage key holding the admin key after a successful verification
 * (step 05, deliverable 1). The key itself is the session flag: it is
 * entered at runtime, never shipped in the client bundle, and sent as a
 * bearer token on every admin API call where the server re-verifies it.
 * sessionStorage (not localStorage) scopes it to the browser tab session.
 */
export const ADMIN_KEY_STORAGE_KEY = 'bidline_admin_key'

/** Parse an /api/* JSON error response; null when absent or malformed. */
async function readApiError(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as {
    error?: string
  } | null
  return body?.error ?? null
}

/**
 * Admin panel (step 05): admin-key gate, then the config form and the live
 * queue overview. State is fetched from /api/admin/state (service-role,
 * admin-key verified) initially and on every realtime queue_entries/venues
 * change — the same re-fetch pattern as the guest queue view. A 10 s clock
 * drives the live "next for X min" elapsed display.
 */
export function AdminPanel() {
  const [adminKey, setAdminKey] = useState<string | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)

  const [state, setState] = useState<AdminState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  // Read in an effect, never during render/prerender (cacheComponents).
  const [now, setNow] = useState<Date | null>(null)

  const signOut = useCallback(() => {
    sessionStorage.removeItem(ADMIN_KEY_STORAGE_KEY)
    setAdminKey(null)
    setState(null)
  }, [])

  const loadState = useCallback(
    async (key: string) => {
      try {
        const response = await fetch('/api/admin/state', {
          headers: { Authorization: `Bearer ${key}` },
        })
        if (response.status === 401) {
          signOut()
          setKeyError('Your admin session is no longer valid — please sign in again.')
          return
        }
        if (!response.ok) {
          setLoadError(
            (await readApiError(response)) ?? 'Could not load the admin state.',
          )
          return
        }
        const data = (await response.json()) as AdminState
        setState(data)
        setLoadError(null)
      } catch {
        setLoadError('Could not load the admin state — please try again.')
      }
    },
    [signOut],
  )

  // Restore the session flag on mount.
  useEffect(() => {
    const stored = sessionStorage.getItem(ADMIN_KEY_STORAGE_KEY)
    if (stored) {
      setAdminKey(stored)
    }
    setAuthChecked(true)
  }, [])

  // Initial load + realtime re-fetch + live clock, while authenticated.
  useEffect(() => {
    if (!adminKey) return
    setNow(new Date())
    void loadState(adminKey)

    const supabase = createBrowserSupabaseClient()
    const channel = supabase
      .channel('bidline-admin-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'queue_entries' },
        () => {
          void loadState(adminKey)
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'venues' },
        () => {
          void loadState(adminKey)
        },
      )
      .subscribe()

    const clock = setInterval(() => setNow(new Date()), 10_000)

    return () => {
      clearInterval(clock)
      void supabase.removeChannel(channel)
    }
  }, [adminKey, loadState])

  async function handleVerify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setKeyError(null)
    setVerifying(true)
    try {
      const response = await fetch('/api/admin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: keyInput }),
      })
      if (!response.ok) {
        setKeyError(
          (await readApiError(response)) ?? 'Could not verify the key.',
        )
        return
      }
      sessionStorage.setItem(ADMIN_KEY_STORAGE_KEY, keyInput)
      setAdminKey(keyInput)
      setKeyInput('')
    } catch {
      setKeyError('Could not verify the key — please try again.')
    } finally {
      setVerifying(false)
    }
  }

  async function runAction(action: AdminAction, entryId?: string) {
    if (!adminKey) return
    setActionError(null)
    setPending(`${action}:${entryId ?? ''}`)
    try {
      const response = await fetch('/api/admin/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminKey}`,
        },
        body: JSON.stringify({ action, entryId: entryId ?? null }),
      })
      if (!response.ok) {
        setActionError(
          (await readApiError(response)) ??
            'The action failed — please try again.',
        )
        return
      }
      await loadState(adminKey)
    } catch {
      setActionError('The action failed — please try again.')
    } finally {
      setPending(null)
    }
  }

  if (!authChecked) {
    return <p className="text-center text-zinc-500">Loading…</p>
  }

  if (!adminKey) {
    return (
      <form
        onSubmit={(event) => void handleVerify(event)}
        className="mx-auto flex w-full max-w-sm flex-col gap-4"
      >
        <div>
          <label
            htmlFor="admin-key"
            className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300"
          >
            Admin key
          </label>
          <input
            id="admin-key"
            type="password"
            required
            autoComplete="current-password"
            value={keyInput}
            onChange={(event) => setKeyInput(event.target.value)}
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-black outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
          />
        </div>
        {keyError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {keyError}
          </p>
        )}
        <button
          type="submit"
          disabled={verifying}
          className="rounded-lg bg-black px-4 py-2 font-medium text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-black"
        >
          {verifying ? 'Verifying…' : 'Sign in'}
        </button>
      </form>
    )
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-zinc-500">
          {state ? state.venue.name : 'Signed in'}
        </p>
        <button
          type="button"
          onClick={signOut}
          className="text-sm text-zinc-500 underline underline-offset-2 hover:text-zinc-800 dark:hover:text-zinc-200"
        >
          Sign out
        </button>
      </div>

      {loadError && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {loadError}
        </p>
      )}

      {state && now && (
        <>
          <AdminConfigForm
            // Remount the form only when the saved venue data actually
            // changes (after a save), so realtime queue refreshes never
            // clobber in-progress edits.
            key={JSON.stringify({ name: state.venue.name, config: state.venue.config })}
            venue={state.venue}
            adminKey={adminKey}
            onSaved={() => loadState(adminKey)}
          />

          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-lg font-medium text-black dark:text-zinc-50">
                Queue overview
              </h2>
              <button
                type="button"
                disabled={pending !== null}
                onClick={() => {
                  if (
                    window.confirm(
                      'Reset the queue? All waiting entries will be removed. This cannot be undone.',
                    )
                  ) {
                    void runAction('reset')
                  }
                }}
                className="rounded-lg border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950"
              >
                Reset queue
              </button>
            </div>

            {actionError && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {actionError}
              </p>
            )}

            <AdminQueueTable
              entries={state.entries}
              config={state.venue.config}
              now={now}
              adminKey={adminKey}
              pending={pending}
              onAction={runAction}
            />
          </section>

          <AdminOutbox messages={state.outbox} />
        </>
      )}
    </div>
  )
}
