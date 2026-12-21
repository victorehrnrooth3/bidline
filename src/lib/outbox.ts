/**
 * Notification outbox — SERVER ONLY (step 06, deliverables 2 + 3).
 *
 * When an entry becomes locked as next, the "you're next" message is also
 * sent to the guest's optional email/phone via the notification_outbox
 * table (MASTER.md §7/§10). This module holds the sender abstraction and
 * the enqueue routine; all rendering/masking stays in src/lib/notifications.ts
 * (MASTER.md §14.4).
 *
 * - NotificationSender: the provider-agnostic interface. The default
 *   implementation is LogSender — it marks the outbox row `sent`
 *   (sent_at = now) and logs the rendered message server-side. No real
 *   email/SMS provider is called, no provider keys are needed, fully local
 *   (MASTER.md §7 "Outbox (v1)").
 * - The sender is selected via the NOTIFICATION_SENDER env var (default
 *   "log"). Real providers (Twilio/Resend) are deferred (MASTER.md §12) and
 *   plug in here — as new NotificationSender implementations selected by
 *   env — without schema changes.
 * - enqueueNextNotifications() inserts one outbox row per contact channel
 *   (email → 'email', phone → 'sms') and hands each row to the sender.
 *
 * EXACTLY-ONCE CONTRACT: enqueueNextNotifications() must be called only
 * when the caller's lock acquisition actually happened — i.e. when
 * lock_next_entry / admin_manual_lock returned true (both return true only
 * for the call that newly acquired the lock, inside the transaction
 * serialized on the venue row). Re-running a refresh or re-locking an
 * already-locked entry returns false and never enqueues, so repeated runs
 * cannot duplicate outbox rows for the same lock acquisition. Each NEW
 * lock acquisition (e.g. a manual lock moving the lock to another entry)
 * notifies again — that is a new acquisition.
 *
 * Never import this module from client code: it reads entry_contacts (PII)
 * via the service-role client.
 */

import type { createServiceRoleSupabaseClient } from './supabase'
import { renderNextMessage } from './notifications'
import type {
  EntryContact,
  OutboxChannel,
  OutboxMessage,
  Venue,
} from './types'

/** Service-role Supabase client (server-only, see src/lib/supabase.ts). */
type ServiceRoleClient = ReturnType<typeof createServiceRoleSupabaseClient>

/** One rendered message handed to a NotificationSender. */
export interface OutboxDelivery {
  /** The outbox row id — the sender marks THIS row sent/failed. */
  id: string
  channel: OutboxChannel
  recipient: string
  renderedText: string
}

/**
 * Provider-agnostic notification sender (step 06, deliverable 2). Real
 * providers implement this interface and are selected via NOTIFICATION_SENDER.
 */
export interface NotificationSender {
  send(message: OutboxDelivery): Promise<void>
}

/**
 * LogSender — the default v1 sender (MASTER.md §7): marks the outbox row
 * `sent` (sent_at = now) and logs the rendered message server-side. No real
 * network calls to any email/SMS provider, no cost, fully local.
 */
export class LogSender implements NotificationSender {
  constructor(private readonly supabase: ServiceRoleClient) {}

  async send(message: OutboxDelivery): Promise<void> {
    const { error } = await this.supabase
      .from('notification_outbox')
      .update({ status: 'sent', sent_at: new Date().toISOString() })
      .eq('id', message.id)

    if (error) {
      throw new Error(
        `outbox: could not mark message ${message.id} as sent: ${error.message}`,
      )
    }

    console.info(
      `[notification-outbox] log sender — ${message.channel} to ${message.recipient}: ${message.renderedText}`,
    )
  }
}

/**
 * Select the sender implementation via NOTIFICATION_SENDER (default "log").
 * Throws on an unknown value so a misconfigured provider name is loud
 * rather than silently dropping notifications.
 */
export function createNotificationSender(
  supabase: ServiceRoleClient,
): NotificationSender {
  const selected = (process.env.NOTIFICATION_SENDER ?? 'log')
    .trim()
    .toLowerCase()

  switch (selected) {
    case 'log':
      return new LogSender(supabase)
    default:
      throw new Error(
        `Unknown NOTIFICATION_SENDER "${selected}" — only "log" is implemented in v1. Real providers are deferred (MASTER.md §12) and plug in here without schema changes.`,
      )
  }
}

/**
 * Enqueue the "you're next" notifications for a NEWLY locked entry
 * (step 06, deliverable 3): one outbox row per contact channel — email if
 * the entry has an email in entry_contacts, sms if it has a phone — with
 * rendered_text from the venue template, then the configured sender marks
 * them sent. Entries without contact info produce no rows.
 *
 * See the module header for the exactly-once contract: call this ONLY when
 * the lock was newly acquired by the current call.
 *
 * Returns the inserted outbox rows (after the sender ran).
 */
export async function enqueueNextNotifications(
  supabase: ServiceRoleClient,
  venue: Pick<Venue, 'id' | 'config'>,
  entryId: string,
): Promise<OutboxMessage[]> {
  // Contact row (PII) — read server-side only, never shipped to clients
  // (MASTER.md §8).
  const { data: contact, error: contactError } = await supabase
    .from('entry_contacts')
    .select('entry_id, email, phone')
    .eq('entry_id', entryId)
    .maybeSingle()
    .overrideTypes<EntryContact, { merge: false }>()

  if (contactError) {
    throw new Error(`outbox: could not read the contact: ${contactError.message}`)
  }

  const deliveries: Array<{ channel: OutboxChannel; recipient: string }> = []
  if (contact?.email) {
    deliveries.push({ channel: 'email', recipient: contact.email })
  }
  if (contact?.phone) {
    deliveries.push({ channel: 'sms', recipient: contact.phone })
  }
  if (deliveries.length === 0) {
    return []
  }

  const renderedText = renderNextMessage(
    venue.config.nextMessageTemplate,
    venue.config.responseWindowMinutes,
  )

  const { data: inserted, error: insertError } = await supabase
    .from('notification_outbox')
    .insert(
      deliveries.map((delivery) => ({
        venue_id: venue.id,
        entry_id: entryId,
        channel: delivery.channel,
        recipient: delivery.recipient,
        rendered_text: renderedText,
      })),
    )
    .select('*')
    .overrideTypes<OutboxMessage[], { merge: false }>()

  if (insertError) {
    throw new Error(`outbox: could not insert rows: ${insertError.message}`)
  }

  const rows = inserted ?? []
  const sender = createNotificationSender(supabase)
  for (const row of rows) {
    await sender.send({
      id: row.id,
      channel: row.channel,
      recipient: row.recipient,
      renderedText: row.rendered_text,
    })
  }

  return rows
}
