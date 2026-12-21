import { jsonError, readJsonBody, asNonEmptyString } from '@/lib/api-helpers'
import { verifyAdminKey } from '@/lib/admin-auth'

/**
 * Admin key verification (step 05, deliverable 1): the /admin gate POSTs the
 * entered key here; the server compares it against ADMIN_KEY (never in the
 * client bundle). On success the client stores the key in sessionStorage and
 * sends it as a bearer token on every subsequent admin API call, where
 * requireAdmin() re-verifies it.
 */
export async function POST(request: Request) {
  const body = await readJsonBody(request)
  if (body === null || typeof body !== 'object') {
    return jsonError('Invalid request body.', 400)
  }

  const key = asNonEmptyString((body as Record<string, unknown>).key)
  if (!key) {
    return jsonError('Missing admin key.', 400)
  }

  try {
    if (verifyAdminKey(key)) {
      return Response.json({ ok: true })
    }
    return jsonError('Invalid admin key.', 401)
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Admin auth unavailable.',
      500,
    )
  }
}
