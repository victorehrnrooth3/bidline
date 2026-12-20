import { createServerSupabaseClient } from '@/lib/supabase'
import type { Venue } from '@/lib/types'
import { JoinForm } from './join-form'

/**
 * Venue name + join form, read from the DB at request time (step 02,
 * deliverable 5). Rendered inside a <Suspense> boundary because
 * cacheComponents is enabled and this performs uncached, request-time data
 * access. Single-venue for now — multi-venue is deferred (MASTER.md §12).
 */
export async function VenueJoin() {
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase
      .from('venues')
      .select('id, name, config')
      .limit(1)
      .maybeSingle()
      .overrideTypes<Pick<Venue, 'id' | 'name' | 'config'>, { merge: false }>()

    if (error || !data) {
      return (
        <p className="text-center text-zinc-500">
          Venue unavailable (has the schema been applied?)
        </p>
      )
    }

    return (
      <section className="flex flex-col gap-6">
        <h2 className="text-center text-2xl font-medium text-black dark:text-zinc-50">
          {data.name}
        </h2>
        <JoinForm
          venueId={data.id}
          acceptingJoins={data.config.acceptingJoins}
        />
      </section>
    )
  } catch {
    // e.g. env vars not configured — keep the page renderable.
    return (
      <p className="text-center text-zinc-500">
        Venue unavailable (check .env.local)
      </p>
    )
  }
}
