/**
 * Bidline domain types (step 01, deliverable 7).
 * Row shapes mirror supabase/schema.sql (MASTER.md §10); timestamps are
 * ISO 8601 UTC strings as returned by PostgREST.
 */

/** Venue configuration, stored in venues.config (MASTER.md §10/§11). */
export interface VenueConfig {
  bidIncrementsCents: number[]
  waiterEnabled: boolean
  gracePeriodMinutes: number
  creditIntervalMinutes: number
  creditAmountCents: number
  maxCreditsCents: number | null
  acceptingJoins: boolean
  venueMode: 'simple' | 'tables'
  seatPolicy: 'rankFirst' | 'bestFit'
  responseWindowMinutes: number | null
  nextMessageTemplate: string
}

export interface Venue {
  id: string
  name: string
  config: VenueConfig
  created_at: string
}

export type TableStatus = 'free' | 'reserved' | 'occupied'

export interface Table {
  id: string
  venue_id: string
  label: string
  capacity: number
  status: TableStatus
  freed_at: string | null
  created_at: string
}

export type EntryStatus = 'waiting' | 'seated' | 'left' | 'removed'

export interface QueueEntry {
  id: string
  venue_id: string
  first_name: string
  display_name: string
  party_size: number
  cash_bid_cents: number
  joined_at: string
  status: EntryStatus
  locked_next: boolean
  locked_at: string | null
  accepted_at: string | null
  assigned_table_id: string | null
}

/** PII — isolated table, never public (MASTER.md §8). */
export interface EntryContact {
  entry_id: string
  email: string | null
  phone: string | null
}

export type OutboxChannel = 'email' | 'sms'
export type OutboxStatus = 'pending' | 'sent' | 'failed'

export interface OutboxMessage {
  id: string
  venue_id: string
  entry_id: string | null
  channel: OutboxChannel
  recipient: string
  rendered_text: string
  status: OutboxStatus
  created_at: string
  sent_at: string | null
}

/**
 * A queue entry plus its computed ranking fields — the element type returned
 * by rankEntries() in src/lib/ranking.ts (MASTER.md §4, implemented step 03+).
 * All money in integer cents.
 */
export interface RankedEntry extends QueueEntry {
  /** 1-based position in the queue (locked entries first, then effective bid). */
  position: number
  /** Accrued wait credits in cents (MASTER.md §6); 0 when waiter is disabled. */
  waitCreditsCents: number
  /** cash_bid_cents + waitCreditsCents — ranking key for non-locked entries. */
  effectiveBidCents: number
}

/**
 * Admin queue-overview row (step 05, deliverable 3): a queue entry plus its
 * ranked position (null for closed entries) and its MASKED contact
 * (src/lib/notifications.ts). The full contact is never sent to the admin
 * client except via the click-to-reveal route (MASTER.md §8).
 */
export interface AdminEntry extends QueueEntry {
  position: number | null
  contact: {
    email: string | null
    phone: string | null
  }
}

/**
 * Admin outbox row (step 06, deliverable 4): a notification_outbox row with
 * the recipient ALREADY MASKED server-side (src/lib/notifications.ts) — the
 * full email/phone never leaves the server (MASTER.md §8).
 */
export interface AdminOutboxMessage {
  id: string
  channel: OutboxChannel
  /** Masked recipient (j•••@domain.tld / +•• ••• •• 45). */
  recipient: string
  rendered_text: string
  status: OutboxStatus
  created_at: string
}

/** Response of GET /api/admin/state (step 05, extended step 06). */
export interface AdminState {
  venue: Pick<Venue, 'id' | 'name' | 'config'>
  entries: AdminEntry[]
  /** Recent outbox messages, newest first, recipients masked (step 06). */
  outbox: AdminOutboxMessage[]
}

/** Admin queue actions (step 05, deliverable 4) — POST /api/admin/action. */
export type AdminAction = 'seat' | 'remove' | 'skip-next' | 'lock' | 'reset'
