/**
 * Venue config validation (MASTER.md §11, step 05 deliverable 2) — the zod
 * schema is the single authoritative validator for admin config saves; the
 * admin form mirrors it client-side for instant feedback and the
 * PUT /api/admin/config route enforces it server-side.
 *
 * Also holds the euros↔cents input helpers used by the admin form (all
 * money is integer cents in storage; euros only at the edges, §14.2).
 */

import { z } from 'zod'
import type { VenueConfig } from './types'

/** Maximum number of bid increments (step 05 deliverable 2). */
export const MAX_BID_INCREMENTS = 6

const positiveInt = (label: string) =>
  z
    .number({ error: `${label} must be a number.` })
    .int(`${label} must be a whole number.`)
    .positive(`${label} must be positive.`)

const nonNegativeInt = (label: string) =>
  z
    .number({ error: `${label} must be a number.` })
    .int(`${label} must be a whole number.`)
    .nonnegative(`${label} must not be negative.`)

/**
 * The authoritative VenueConfig validator. The annotation makes the schema's
 * output type check against the domain type at compile time.
 */
export const venueConfigSchema: z.ZodType<VenueConfig> = z.object({
  bidIncrementsCents: z
    .array(positiveInt('Each bid increment'), {
      error: 'Bid increments must be a list of amounts.',
    })
    .min(1, 'Add at least one bid increment.')
    .max(MAX_BID_INCREMENTS, `At most ${MAX_BID_INCREMENTS} bid increments.`)
    .refine(
      (amounts) => new Set(amounts).size === amounts.length,
      'Bid increments must not contain duplicates.',
    ),
  waiterEnabled: z.boolean({
    error: 'waiterEnabled must be a boolean.',
  }),
  gracePeriodMinutes: nonNegativeInt('Grace period'),
  creditIntervalMinutes: nonNegativeInt('Credit interval').refine(
    (value) => value >= 1,
    'Credit interval must be at least 1 minute.',
  ),
  creditAmountCents: nonNegativeInt('Credit amount'),
  maxCreditsCents: nonNegativeInt('Max credits').nullable(),
  acceptingJoins: z.boolean({ error: 'acceptingJoins must be a boolean.' }),
  venueMode: z.enum(['simple', 'tables'], {
    error: 'Venue mode must be "simple" or "tables".',
  }),
  seatPolicy: z.enum(['rankFirst', 'bestFit'], {
    error: 'Seat policy must be "rankFirst" or "bestFit".',
  }),
  responseWindowMinutes: nonNegativeInt('Response window').nullable(),
  nextMessageTemplate: z
    .string({ error: 'Message template must be text.' })
    .trim()
    .min(1, 'Message template must not be empty.'),
})

/** Venue display name (step 05 deliverable 2). */
export const venueNameSchema = z
  .string({ error: 'Venue name must be text.' })
  .trim()
  .min(1, 'Venue name must not be empty.')
  .max(100, 'Venue name must be 100 characters or fewer.')

/** Body of PUT /api/admin/config. */
export const adminConfigBodySchema = z.object({
  name: venueNameSchema,
  config: venueConfigSchema,
})

/** First human-readable issue message of a failed safeParse. */
export function firstIssueMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Invalid config.'
}

/**
 * Parse a euro amount typed into the admin form ("2.50", "10", "2,50") into
 * integer cents. Returns null when the input is not a valid non-negative
 * amount with a leading digit and at most two decimals. Positivity/range
 * rules are enforced by the schema, not here.
 */
export function parseEurosToCents(input: string): number | null {
  const trimmed = input.trim().replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return null
  }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) {
    return null
  }
  return Math.round(value * 100)
}

/** Format integer cents as a euro input value for the admin form ("250" → "2.50"). */
export function formatCentsAsEurosInput(cents: number): string {
  return (cents / 100).toFixed(2)
}
