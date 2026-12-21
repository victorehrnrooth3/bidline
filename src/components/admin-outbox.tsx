'use client'

import type { AdminOutboxMessage, OutboxStatus } from '@/lib/types'

/**
 * Notification outbox view (step 06, deliverable 4): the most recent
 * email/SMS "you're next" messages — channel, MASKED recipient, rendered
 * text, status, created-at. Recipients arrive already masked from
 * /api/admin/state; the full email/phone never leaves the server
 * (MASTER.md §8). Refreshed with the rest of the admin state on every
 * realtime queue_entries/venues change (outbox rows are written right after
 * a lock change on queue_entries, so the same re-fetch picks them up).
 */

const statusStyles: Record<OutboxStatus, string> = {
  sent: 'text-green-600 dark:text-green-400',
  pending: 'text-amber-600 dark:text-amber-400',
  failed: 'text-red-600 dark:text-red-400',
}

const channelLabels: Record<AdminOutboxMessage['channel'], string> = {
  email: 'email',
  sms: 'sms',
}

/** Format an ISO UTC timestamp as local date + time at render time (§14.3). */
function formatCreatedAt(iso: string): string {
  return new Date(iso).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function AdminOutbox({ messages }: { messages: AdminOutboxMessage[] }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-medium text-black dark:text-zinc-50">
        Notification outbox
      </h2>
      <p className="text-xs text-zinc-500">
        Log-only sender (no real email/SMS is sent) — recipients are masked.
      </p>

      {messages.length === 0 ? (
        <p className="text-sm text-zinc-500">No notifications sent yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
                <th className="py-2 pr-3 font-medium">Channel</th>
                <th className="py-2 pr-3 font-medium">Recipient</th>
                <th className="py-2 pr-3 font-medium">Message</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((message) => (
                <tr
                  key={message.id}
                  className="border-b border-zinc-100 align-top dark:border-zinc-900"
                >
                  <td className="py-2 pr-3 text-zinc-500">
                    {channelLabels[message.channel]}
                  </td>
                  <td className="py-2 pr-3 text-xs text-zinc-700 dark:text-zinc-300">
                    {message.recipient}
                  </td>
                  <td className="py-2 pr-3 text-zinc-700 dark:text-zinc-300">
                    {message.rendered_text}
                  </td>
                  <td
                    className={`py-2 pr-3 font-medium ${statusStyles[message.status]}`}
                  >
                    {message.status}
                  </td>
                  <td className="py-2 text-xs text-zinc-500">
                    {formatCreatedAt(message.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
