import { Suspense } from 'react'
import { VenueName } from '@/components/venue-name'

/**
 * Minimal placeholder landing page (step 01, deliverable 9).
 * All queue UI, bidding, locks and admin live in steps 02–08.
 */
export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-zinc-50 p-8 text-center dark:bg-black">
      <h1 className="text-4xl font-semibold tracking-tight text-black dark:text-zinc-50">
        Bidline
      </h1>
      <Suspense
        fallback={<p className="text-lg text-zinc-500">Bidline — loading…</p>}
      >
        <VenueName />
      </Suspense>
    </main>
  )
}
