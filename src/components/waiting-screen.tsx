'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { ENTRY_ID_STORAGE_KEY } from './join-form'
import { QueueView } from './queue-view'

/**
 * Waiting screen (step 02, deliverables 6 + 8). Requires an active entry id
 * in localStorage; without one it redirects to /. The queue itself —
 * including the "You are #N" summary and own-entry highlight — is rendered
 * by QueueView.
 */
export function WaitingScreen() {
  const router = useRouter()
  const [entryId, setEntryId] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    const id = localStorage.getItem(ENTRY_ID_STORAGE_KEY)
    if (!id) {
      router.replace('/')
      return
    }
    setEntryId(id)
    setChecked(true)
  }, [router])

  if (!checked || !entryId) {
    // Redirect to / is in progress (or localStorage is unavailable).
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center p-6">
        <p className="text-center text-zinc-500">Loading…</p>
      </main>
    )
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 p-6">
      <header className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-black dark:text-zinc-50">
          You&apos;re in the queue
        </h1>
      </header>
      <QueueView ownEntryId={entryId} />
    </main>
  )
}
