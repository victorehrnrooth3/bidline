/**
 * Name validation & display-name disambiguation (MASTER.md §8) — pure
 * functions. The join_queue RPC (supabase/step-02-join-queue.sql) mirrors
 * this logic server-side in SQL; both must stay in sync.
 */

export const FIRST_NAME_MAX_LENGTH = 30

export type FirstNameValidation =
  | { ok: true; name: string }
  | { ok: false; error: string }

/**
 * Validate a first name (MASTER.md §8): trimmed, non-empty, 1–30 characters.
 * Returns the trimmed name on success, an error message otherwise.
 */
export function validateFirstName(input: string): FirstNameValidation {
  const name = input.trim()
  if (name.length === 0) {
    return { ok: false, error: 'Please enter your first name.' }
  }
  if (name.length > FIRST_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `First name must be ${FIRST_NAME_MAX_LENGTH} characters or fewer.`,
    }
  }
  return { ok: true, name }
}

/**
 * Display name per MASTER.md §8: the entered first name, or "<Name> (N)"
 * where N = (number of currently-waiting entries with the same first name,
 * case-insensitive) + 1. First "Anna" → `Anna`; second waiting "Anna" →
 * `Anna (2)`; third → `Anna (3)`.
 *
 * Numbering is stable: it is computed once at join time and never
 * renumbers when other entries leave.
 *
 * @param firstName          the validated (trimmed) first name being joined
 * @param waitingFirstNames  first_name values of all currently-waiting entries
 */
export function computeDisplayName(
  firstName: string,
  waitingFirstNames: string[],
): string {
  const name = firstName.trim()
  const duplicates = waitingFirstNames.filter(
    (other) => other.trim().toLowerCase() === name.toLowerCase(),
  ).length
  return duplicates === 0 ? name : `${name} (${duplicates + 1})`
}
