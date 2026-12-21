/**
 * Notification rendering & contact masking (MASTER.md §7/§8) — pure
 * functions: no side effects, no DB calls.
 *
 * Per MASTER.md §14.4 all notification rendering/masking lives ONLY in this
 * module: the next-message template rendering (step 06) and the admin
 * contact masking (step 05).
 */

/** Default next-message template (MASTER.md §7), seeded in venues.config. */
export const DEFAULT_NEXT_MESSAGE_TEMPLATE =
  "You're next! Make your way over in the next {{minutes}} minutes to keep your place."

/**
 * Timing-free default (MASTER.md §7): used when responseWindowMinutes is
 * null (admin chose "no timing requirement") and no custom template is set.
 */
export const TIMING_FREE_NEXT_MESSAGE =
  "You're next! Please make your way over to keep your place."

/** The {{minutes}} placeholder used in nextMessageTemplate (MASTER.md §7). */
const MINUTES_PLACEHOLDER = '{{minutes}}'

/**
 * Render the "you're next" message from the venue template (MASTER.md §7).
 *
 * - Window set (e.g. 10): every {{minutes}} placeholder is replaced with the
 *   window value — default template renders "…in the next 10 minutes…".
 * - Window null AND the template is the default: the timing-free default
 *   message is rendered instead.
 * - Window null AND a custom template: {{minutes}} renders empty (the admin
 *   chose no timing requirement, so no minutes value is substituted).
 *
 * All occurrences of the placeholder are substituted (split/join, no regex).
 */
export function renderNextMessage(
  template: string,
  responseWindowMinutes: number | null,
): string {
  if (responseWindowMinutes === null) {
    if (template.trim() === DEFAULT_NEXT_MESSAGE_TEMPLATE) {
      return TIMING_FREE_NEXT_MESSAGE
    }
    return template.split(MINUTES_PLACEHOLDER).join('')
  }
  return template
    .split(MINUTES_PLACEHOLDER)
    .join(String(responseWindowMinutes))
}

/**
 * Mask an email for admin display (MASTER.md §8): the first character of
 * the local part stays visible, the rest is masked, the domain is kept —
 * e.g. "john@example.com" → "j•••@example.com".
 *
 * The mask has a fixed shape so it does not leak the local-part length.
 * Inputs without a usable local part or domain degrade to "•••".
 */
export function maskEmail(email: string): string {
  const trimmed = email.trim()
  const at = trimmed.indexOf('@')
  if (at <= 0 || at === trimmed.length - 1) {
    return '•••'
  }
  const local = trimmed.slice(0, at)
  const domain = trimmed.slice(at + 1)
  return `${local.slice(0, 1)}•••@${domain}`
}

/**
 * Mask a phone number for admin display (MASTER.md §8): everything except
 * the last two digits is masked — e.g. "+32 470 12 34 56" → "+•• ••• •• 56".
 * A leading "+" is preserved. The mask has a fixed shape so it does not
 * leak the number's length. Inputs with no digits degrade to "•••".
 */
export function maskPhone(phone: string): string {
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length === 0) {
    return '•••'
  }
  const lastTwo = digits.slice(-2).padStart(2, '•')
  const prefix = trimmed.startsWith('+') ? '+' : ''
  return `${prefix}•• ••• •• ${lastTwo}`
}
