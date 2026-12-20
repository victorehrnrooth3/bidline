import { timingSafeEqual } from 'node:crypto'
import { jsonError } from '@/lib/api-helpers'
import { refreshNextLock } from '@/lib/refresh-next'

/**
 * Scheduled next-lock refresh (step 04, deliverables 1–3): the 15–30 s
 * schedule (pg_cron or an external scheduler) POSTs here with
 * `Authorization: Bearer <CRON_SECRET>`. This is the ONLY HTTP-exposed
 * refresh invocation; mutation paths invoke refreshNextLock() in-process
 * instead (server-only invocation, deliverable 3).
 *
 * The route is intentionally thin: the rule itself lives in
 * src/lib/refresh-next.ts (shared ranking module + transactional
 * lock_next_entry RPC).
 */

function secretsEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function POST(request: Request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    return jsonError('CRON_SECRET is not configured on the server.', 500)
  }

  const authorization = request.headers.get('authorization') ?? ''
  const provided = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : ''

  if (!provided || !secretsEqual(provided, cronSecret)) {
    return jsonError('Unauthorized.', 401)
  }

  try {
    const result = await refreshNextLock()
    return Response.json(result)
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Refresh failed.'
    return jsonError(message, 500)
  }
}
