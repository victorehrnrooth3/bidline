import { jsonError } from '@/lib/api-helpers'
import { requireAdmin } from '@/lib/admin-auth'
import { maskEmail, maskPhone } from '@/lib/notifications'
import { rankEntries } from '@/lib/ranking'
import { createServiceRoleSupabaseClient } from '@/lib/supabase'
import type {
  AdminEntry,
  AdminOutboxMessage,
  AdminState,
  EntryContact,
  OutboxMessage,
  QueueEntry,
  Venue,
} from '@/lib/types'

/**
 * Admin state (step 05, deliverables 3 + 6; extended step 06, deliverable 4):
 * the venue config plus the full queue overview — waiting entries ranked per
 * MASTER.md §4 (position set), then closed entries most-recent-first
 * (position null) — with each entry's contact MASKED
 * (src/lib/notifications.ts), plus the recent notification outbox messages
 * with MASKED recipients. Reads entry_contacts / notification_outbox via the
 * service-role client, so full values never reach the client bundle;
 * click-to-reveal fetches a contact separately from /api/admin/contact.
 *
 * Requires a valid admin key (Authorization: Bearer <ADMIN_KEY>).
 */
export async function GET(request: Request) {
  const unauthorized = requireAdmin(request)
  if (unauthorized) return unauthorized

  const supabase = createServiceRoleSupabaseClient()

  // Single venue for now — multi-venue is deferred (MASTER.md §12).
  const { data: venue, error: venueError } = await supabase
    .from('venues')
    .select('id, name, config')
    .limit(1)
    .maybeSingle()
    .overrideTypes<Pick<Venue, 'id' | 'name' | 'config'>, { merge: false }>()

  if (venueError) {
    return jsonError(`Could not read the venue: ${venueError.message}`, 500)
  }
  if (!venue) {
    return jsonError('No venue configured.', 404)
  }

  const { data: entries, error: entriesError } = await supabase
    .from('queue_entries')
    .select('*')
    .eq('venue_id', venue.id)
    .overrideTypes<QueueEntry[], { merge: false }>()

  if (entriesError) {
    return jsonError(`Could not read the queue: ${entriesError.message}`, 500)
  }

  const all = entries ?? []
  const waiting = all.filter((entry) => entry.status === 'waiting')
  const closed = all
    .filter((entry) => entry.status !== 'waiting')
    .sort((a, b) => (a.joined_at < b.joined_at ? 1 : -1))

  const ranked = rankEntries(waiting, venue.config, new Date())

  // Contacts (PII) are read server-side only and masked before shipping
  // (MASTER.md §8). Closed entries were purged on close, so they have none.
  const contactsByEntry = new Map<string, EntryContact>()
  if (all.length > 0) {
    const { data: contacts, error: contactsError } = await supabase
      .from('entry_contacts')
      .select('*')
      .in(
        'entry_id',
        all.map((entry) => entry.id),
      )
      .overrideTypes<EntryContact[], { merge: false }>()

    if (contactsError) {
      return jsonError(
        `Could not read contacts: ${contactsError.message}`,
        500,
      )
    }
    for (const contact of contacts ?? []) {
      contactsByEntry.set(contact.entry_id, contact)
    }
  }

  const toAdminEntry = (
    entry: QueueEntry,
    position: number | null,
  ): AdminEntry => {
    const contact = contactsByEntry.get(entry.id)
    return {
      ...entry,
      position,
      contact: {
        email: contact?.email ? maskEmail(contact.email) : null,
        phone: contact?.phone ? maskPhone(contact.phone) : null,
      },
    }
  }

  // Recent outbox messages (step 06, deliverable 4) — the recipient is
  // masked server-side per channel; the full email/phone never leaves the
  // server (MASTER.md §8). Newest first, capped at 50 rows.
  const { data: outboxRows, error: outboxError } = await supabase
    .from('notification_outbox')
    .select('id, channel, recipient, rendered_text, status, created_at')
    .eq('venue_id', venue.id)
    .order('created_at', { ascending: false })
    .limit(50)
    .overrideTypes<
      Array<
        Pick<
          OutboxMessage,
          'id' | 'channel' | 'recipient' | 'rendered_text' | 'status' | 'created_at'
        >
      >,
      { merge: false }
    >()

  if (outboxError) {
    return jsonError(`Could not read the outbox: ${outboxError.message}`, 500)
  }

  const outbox: AdminOutboxMessage[] = (outboxRows ?? []).map((row) => ({
    id: row.id,
    channel: row.channel,
    recipient:
      row.channel === 'email'
        ? maskEmail(row.recipient)
        : maskPhone(row.recipient),
    rendered_text: row.rendered_text,
    status: row.status,
    created_at: row.created_at,
  }))

  const state: AdminState = {
    venue,
    entries: [
      ...ranked.map((entry) => toAdminEntry(entry, entry.position)),
      ...closed.map((entry) => toAdminEntry(entry, null)),
    ],
    outbox,
  }

  return Response.json(state)
}
