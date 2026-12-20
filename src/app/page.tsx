import { Suspense } from 'react'
import { VenueJoin } from '@/components/venue-join'

/**
 * Landing page (step 02, deliverable 5): venue name + one-line pitch +
 * the join form. The venue row is read at request time on the server, so it
 * sits in a <Suspense> boundary (cacheComponents is enabled).
 */
export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-8 p-6">
      <header className="text-center">
        <h1 className="text-4xl font-semibold tracking-tight text-black dark:text-zinc-50">
          Bidline
        </h1>
        <p className="mt-2 text-zinc-600 dark:text-zinc-400">
          Join the queue — and bid to move up.
        </p>
      </header>
      <Suspense
        fallback={
          <p className="text-center text-zinc-500">Loading the queue…</p>
        }
      >
        <VenueJoin />
      </Suspense>
    </main>
  )
}
