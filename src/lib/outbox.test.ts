import { afterEach, describe, expect, it } from 'vitest'
import {
  LogSender,
  createNotificationSender,
  enqueueNextNotifications,
} from './outbox'
import { DEFAULT_NEXT_MESSAGE_TEMPLATE } from './notifications'
import type { createServiceRoleSupabaseClient } from './supabase'
import type { VenueConfig } from './types'

/**
 * Unit tests for the step-06 outbox module. The Supabase client is stubbed
 * with the same chain shape the module uses (from().select().eq().maybeSingle()
 * / from().insert().select() / from().update().eq(), each with the
 * overrideTypes() passthrough) — the REAL database behavior is covered by
 * scripts/verify-step06.mjs against the live project.
 */

type ServiceRoleClient = ReturnType<typeof createServiceRoleSupabaseClient>

/** Justified cast: a minimal structural stub of the service-role client. */
function asClient(stub: unknown): ServiceRoleClient {
  return stub as ServiceRoleClient
}

/** A thenable that also exposes the overrideTypes() passthrough. */
function thenable<T>(value: T) {
  const promise = Promise.resolve(value)
  return Object.assign(promise, { overrideTypes: () => promise })
}

interface StubState {
  contact: { entry_id: string; email: string | null; phone: string | null } | null
  inserted: Array<Record<string, unknown>>
  updates: Array<{ id: string; values: Record<string, unknown> }>
}

function makeStub(state: StubState): ServiceRoleClient {
  return asClient({
    from: (table: string) => {
      if (table === 'entry_contacts') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                thenable({ data: state.contact, error: null }),
            }),
          }),
        }
      }
      if (table === 'notification_outbox') {
        return {
          insert: (payload: Array<Record<string, unknown>>) => ({
            select: () => {
              const rows = payload.map((row, index) => ({
                id: `row-${index}`,
                status: 'pending',
                sent_at: null,
                created_at: '2026-01-01T00:00:00.000Z',
                ...row,
              }))
              state.inserted = rows
              return thenable({ data: rows, error: null })
            },
          }),
          update: (values: Record<string, unknown>) => ({
            eq: (_column: string, id: string) => {
              state.updates.push({ id, values })
              return Promise.resolve({ error: null })
            },
          }),
        }
      }
      throw new Error(`unexpected table: ${table}`)
    },
  })
}

const venueConfig: VenueConfig = {
  bidIncrementsCents: [100, 200, 500],
  waiterEnabled: false,
  gracePeriodMinutes: 20,
  creditIntervalMinutes: 10,
  creditAmountCents: 50,
  maxCreditsCents: 300,
  acceptingJoins: true,
  venueMode: 'simple',
  seatPolicy: 'bestFit',
  responseWindowMinutes: 10,
  nextMessageTemplate: DEFAULT_NEXT_MESSAGE_TEMPLATE,
}

const venue = { id: 'venue-1', config: venueConfig }

const originalSenderEnv = process.env.NOTIFICATION_SENDER
afterEach(() => {
  if (originalSenderEnv === undefined) {
    delete process.env.NOTIFICATION_SENDER
  } else {
    process.env.NOTIFICATION_SENDER = originalSenderEnv
  }
})

describe('createNotificationSender (step 06, deliverable 2)', () => {
  it('defaults to LogSender when NOTIFICATION_SENDER is unset', () => {
    delete process.env.NOTIFICATION_SENDER
    const sender = createNotificationSender(makeStub({ contact: null, inserted: [], updates: [] }))
    expect(sender).toBeInstanceOf(LogSender)
  })

  it('selects LogSender for "log" (case/whitespace-insensitive)', () => {
    process.env.NOTIFICATION_SENDER = ' Log '
    const sender = createNotificationSender(makeStub({ contact: null, inserted: [], updates: [] }))
    expect(sender).toBeInstanceOf(LogSender)
  })

  it('throws on an unknown sender so misconfiguration is loud', () => {
    process.env.NOTIFICATION_SENDER = 'twilio'
    expect(() =>
      createNotificationSender(makeStub({ contact: null, inserted: [], updates: [] })),
    ).toThrow(/Unknown NOTIFICATION_SENDER/)
  })
})

describe('LogSender.send', () => {
  it('marks the outbox row sent with sent_at set', async () => {
    const state: StubState = { contact: null, inserted: [], updates: [] }
    const sender = new LogSender(makeStub(state))
    await sender.send({
      id: 'row-0',
      channel: 'email',
      recipient: 'a@example.com',
      renderedText: 'hello',
    })
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]?.id).toBe('row-0')
    expect(state.updates[0]?.values.status).toBe('sent')
    expect(typeof state.updates[0]?.values.sent_at).toBe('string')
  })
})

describe('enqueueNextNotifications (step 06, deliverable 3)', () => {
  it('inserts exactly two rows (email + sms) for a contact with both, rendered from the template, and marks them sent', async () => {
    const state: StubState = {
      contact: {
        entry_id: 'entry-1',
        email: 'anna@example.com',
        phone: '+32 470 12 34 56',
      },
      inserted: [],
      updates: [],
    }
    delete process.env.NOTIFICATION_SENDER

    const rows = await enqueueNextNotifications(makeStub(state), venue, 'entry-1')

    expect(rows).toHaveLength(2)
    const channels = state.inserted.map((row) => row.channel).sort()
    expect(channels).toEqual(['email', 'sms'])
    const recipients = state.inserted.map((row) => row.recipient).sort()
    expect(recipients).toEqual(['+32 470 12 34 56', 'anna@example.com'])
    for (const row of state.inserted) {
      expect(row.venue_id).toBe('venue-1')
      expect(row.entry_id).toBe('entry-1')
      expect(row.rendered_text).toBe(
        "You're next! Make your way over in the next 10 minutes to keep your place.",
      )
    }
    // LogSender marked every inserted row sent.
    expect(state.updates.map((update) => update.id).sort()).toEqual([
      'row-0',
      'row-1',
    ])
  })

  it('inserts only an email row when the contact has no phone', async () => {
    const state: StubState = {
      contact: { entry_id: 'entry-1', email: 'anna@example.com', phone: null },
      inserted: [],
      updates: [],
    }
    const rows = await enqueueNextNotifications(makeStub(state), venue, 'entry-1')
    expect(rows).toHaveLength(1)
    expect(state.inserted[0]?.channel).toBe('email')
  })

  it('inserts nothing when the entry has no contact row', async () => {
    const state: StubState = { contact: null, inserted: [], updates: [] }
    const rows = await enqueueNextNotifications(makeStub(state), venue, 'entry-1')
    expect(rows).toEqual([])
    expect(state.inserted).toEqual([])
    expect(state.updates).toEqual([])
  })

  it('inserts nothing when the contact row has neither email nor phone', async () => {
    const state: StubState = {
      contact: { entry_id: 'entry-1', email: null, phone: null },
      inserted: [],
      updates: [],
    }
    const rows = await enqueueNextNotifications(makeStub(state), venue, 'entry-1')
    expect(rows).toEqual([])
    expect(state.inserted).toEqual([])
  })

  it('renders the timing-free default when the window is null', async () => {
    const state: StubState = {
      contact: { entry_id: 'entry-1', email: 'anna@example.com', phone: null },
      inserted: [],
      updates: [],
    }
    await enqueueNextNotifications(makeStub(state), {
      id: 'venue-1',
      config: { ...venueConfig, responseWindowMinutes: null },
    }, 'entry-1')
    expect(state.inserted[0]?.rendered_text).toBe(
      "You're next! Please make your way over to keep your place.",
    )
  })
})
