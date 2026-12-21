/**
 * Admin-key verification (step 05, deliverable 1) — SERVER ONLY.
 *
 * The admin key is read from process.env.ADMIN_KEY (no NEXT_PUBLIC_ prefix),
 * so it is never inlined into the client bundle. The browser sends the key
 * it was given at the /admin gate on every admin API call as
 * `Authorization: Bearer <key>`; each route verifies it here before touching
 * the service-role client. Comparison is timing-safe, same pattern as the
 * CRON_SECRET check in /api/refresh-next.
 *
 * Never import this module from client code — it reads a server-only env var
 * and uses node:crypto.
 */

import { timingSafeEqual } from 'node:crypto'
import { jsonError } from './api-helpers'

function secretsEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Verify a provided admin key against ADMIN_KEY.
 * Throws when ADMIN_KEY is not configured on the server.
 */
export function verifyAdminKey(provided: string | null): boolean {
  if (typeof window !== 'undefined') {
    throw new Error('verifyAdminKey is server-only')
  }
  const expected = process.env.ADMIN_KEY
  if (!expected) {
    throw new Error('ADMIN_KEY is not configured on the server.')
  }
  if (!provided) return false
  return secretsEqual(provided, expected)
}

/** Extract the bearer token from the Authorization header, else null. */
export function readBearerToken(request: Request): string | null {
  const authorization = request.headers.get('authorization') ?? ''
  if (!authorization.startsWith('Bearer ')) return null
  const token = authorization.slice('Bearer '.length).trim()
  return token === '' ? null : token
}

/**
 * Guard for admin route handlers: returns null when the request carries a
 * valid admin key, otherwise the error Response to return (401, or 500 when
 * ADMIN_KEY is missing server-side).
 */
export function requireAdmin(request: Request): Response | null {
  try {
    if (verifyAdminKey(readBearerToken(request))) {
      return null
    }
    return jsonError('Invalid admin key.', 401)
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Admin auth unavailable.',
      500,
    )
  }
}
