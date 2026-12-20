/** Shared helpers for the /api/* route handlers (step 04). */

/** JSON error response with a stable { error } shape for the client. */
export function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status })
}

/** Parse the request JSON body; null when absent or malformed. */
export async function readJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json()
  } catch {
    return null
  }
}

/** Narrow an unknown JSON value to a non-empty string, else null. */
export function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}
