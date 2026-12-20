import { createServerSupabaseClient } from '@/lib/supabase'
import type { Venue } from '@/lib/types'

/**
 * Placeholder venue name, read from the DB (step 01, deliverable 9).
 * Rendered inside a <Suspense> boundary because cacheComponents is enabled
 * and this performs uncached, request-time data access.
 */
export async function VenueName() {
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase
      .from('venues')
      .select('name')
      .limit(1)
      .maybeSingle()
      .overrideTypes<Pick<Venue, 'name'>, { merge: false }>()

    if (error || !data) {
      return (
        <p className="text-lg text-zinc-500">
          Bidline — venue unavailable (has the schema been applied?)
        </p>
      )
    }

    return (
      <p className="text-lg text-zinc-700 dark:text-zinc-300">
        Bidline — {data.name}
      </p>
    )
  } catch {
    // e.g. env vars not configured yet — keep the placeholder page renderable.
    return (
      <p className="text-lg text-zinc-500">
        Bidline — venue unavailable (check .env.local)
      </p>
    )
  }
}
