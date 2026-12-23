'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { rankEntries } from '@/lib/ranking'
import { createBrowserSupabaseClient } from '@/lib/supabase'
import type { QueueEntry, Venue } from '@/lib/types'
import { ENTRY_ID_STORAGE_KEY } from './join-form'

interface QueueViewProps {
  /** The guest's own entry id (from localStorage). */
  ownEntryId: string
}

type LoadState = 'loading' | 'ready' | 'error'

type VenueStub = Pick<Venue, 'id' | 'name' | 'config'>

type NotificationPermissionState = NotificationPermission | 'unavailable'

/**
 * Notification API permission snapshots for useSyncExternalStore (step 04,
 * deliverable 8) — the permission is external system state, read without
 * setState-in-effect. The subscribe is a no-op: within the app the
 * permission only changes via the explicit "Enable notifications" button,
 * which records the result in local component state.
 */
function subscribeNotificationPermission(): () => void {
  return () => {}
}

function getNotificationPermissionSnapshot(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unavailable'
  }
  return Notification.permission
}

function getServerNotificationPermissionSnapshot(): NotificationPermissionState {
  return 'default'
}

/**
 * localStorage key prefix recording which lock acquisition already fired
 * the guest's lock notification (step 04, deliverable 8): the value stored
 * is the entry's locked_at of the notified acquisition.
 */
const NOTIFIED_LOCK_STORAGE_PREFIX = 'bidline_notified_lock_'

/** Format integer cents as euros at render time (MASTER.md §14.2). */
function formatEuros(cents: number): string {
  return `€${(cents / 100).toFixed(2)}`
}

/** Bid-button label in euros (step 03): €1, €2, €5 for whole amounts. */
function formatBidLabel(cents: number): string {
  return cents % 100 === 0 ? `€${cents / 100}` : formatEuros(cents)
}

/** Format an ISO UTC timestamp as local HH:MM at render time (§14.3). */
function formatJoinedAt(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Small clock icon marking the wait-credits portion (MASTER.md §6). */
function ClockIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      className="h-3 w-3 shrink-0 self-center"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" strokeLinecap="round" />
    </svg>
  )
}

/** Parse an /api/* JSON response body; null when absent or malformed. */
async function readApiError(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as {
    error?: string
  } | null
  return body?.error ?? null
}

/**
 * The live queue (step 02, deliverables 7–9; step 03 bidding; step 04 next
 * lock): initial fetch + Supabase Realtime postgres_changes subscription on
 * queue_entries (which contains no PII, MASTER.md §8), ranked per §4.
 * Renders position, display name, party size, cash bid in green, joined-at
 * (HH:MM), and — from step 04 — a distinct "Next" badge on the locked
 * entry. Only status = 'waiting' entries.
 *
 * Own-entry highlight is local-only (localStorage id match): ring +
 * background + a "You" label. If the own entry is no longer waiting (stale
 * id, or it left/was removed), the id is cleared silently and the guest is
 * redirected to /.
 *
 * Step 03: bid buttons (one per venue.config.bidIncrementsCents amount),
 * the own-entry summary ("You are #N — €X bid"), and a "Leave queue"
 * button. Step 04 refactor: all mutations (bid, leave, accept, reject) go
 * through same-origin /api/* server routes, which call the RPCs server-side
 * and then run the next-lock refresh in-process (deliverables 2–3).
 *
 * Step 04 additions:
 * - "You're next" panel on the own entry while locked, with Accept your
 *   spot / Reject your spot buttons (leave-queue remains available).
 * - Browser notifications (deliverable 8): an explicit "Enable
 *   notifications" button requests Notification API permission (never
 *   auto-prompted). When the own entry transitions to locked, fire exactly
 *   once per lock acquisition: in-app banner "You're next!" + browser
 *   system notification if permission was granted (banner only when
 *   denied/unavailable). The notified locked_at is recorded in
 *   localStorage, so re-renders, reconnects and realtime replays never
 *   duplicate a notification.
 *
 * Step 07 additions (wait credits, MASTER.md §6):
 * - rankEntries now ranks non-locked entries by cash + wait credits
 *   (computeWaitCreditsCents in src/lib/ranking.ts); locked entries stay
 *   on top regardless of credits.
 * - Each row renders the cash portion green and the credits portion grey
 *   with a clock icon, shown only when credits > 0. No permanent legend:
 *   the breakdown appears in a tooltip on the amount — hover on PC, tap
 *   to open on mobile, tapping anywhere else dismisses it. The own entry
 *   always shows the full breakdown inline instead.
 * - A 30 s clock re-runs rankEntries with a fresh `now`, so credits
 *   accrue and positions drift live between realtime events.
 */
export function QueueView({ ownEntryId }: QueueViewProps) {
  const router = useRouter()
  const [venue, setVenue] = useState<VenueStub | null>(null)
  const [entries, setEntries] = useState<QueueEntry[]>([])
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [bannerVisible, setBannerVisible] = useState(false)
  // Step 04, deliverable 8: permission override records the result of the
  // explicit button; otherwise the live external snapshot is used.
  const [permissionOverride, setPermissionOverride] =
    useState<NotificationPermissionState | null>(null)
  const livePermission = useSyncExternalStore(
    subscribeNotificationPermission,
    getNotificationPermissionSnapshot,
    getServerNotificationPermissionSnapshot,
  )
  const notificationPermission = permissionOverride ?? livePermission

  // Step 07, deliverable 4: a 30 s clock re-runs rankEntries with a fresh
  // `now` so wait credits accrue and positions drift live between realtime
  // events (MASTER.md §6). Set from the async load callback and the
  // interval below, never read during render.
  const [now, setNow] = useState<Date | null>(null)

  // Step 07, deliverable 3: credit-breakdown tooltip state. Hover (PC)
  // sets hoveredTooltipId; click/tap toggles pinnedTooltipId; the open
  // tooltip is pinned ?? hovered, so at most one is open at a time.
  // Tap-elsewhere dismisses the pinned tooltip (document listener below).
  const [hoveredTooltipId, setHoveredTooltipId] = useState<string | null>(null)
  const [pinnedTooltipId, setPinnedTooltipId] = useState<string | null>(null)
  const openTooltipId = pinnedTooltipId ?? hoveredTooltipId

  useEffect(() => {
    const supabase = createBrowserSupabaseClient()
    let cancelled = false

    async function load() {
      // Single venue for now — multi-venue is deferred (MASTER.md §12).
      const { data: venueData, error: venueError } = await supabase
        .from('venues')
        .select('id, name, config')
        .limit(1)
        .maybeSingle()
        .overrideTypes<VenueStub, { merge: false }>()

      if (cancelled) return
      if (venueError || !venueData) {
        setLoadState('error')
        setError(venueError?.message ?? 'Venue unavailable.')
        return
      }
      setVenue(venueData)
      // Step 07: refresh the ranking clock on every fetch (initial +
      // realtime); the 30 s interval below covers the time between fetches.
      // Set here in the async callback, not synchronously in the effect.
      setNow(new Date())

      const { data, error: queueError } = await supabase
        .from('queue_entries')
        .select('*')
        .eq('venue_id', venueData.id)
        .eq('status', 'waiting')
        .overrideTypes<QueueEntry[], { merge: false }>()

      if (cancelled) return
      if (queueError) {
        setLoadState('error')
        setError(queueError.message)
        return
      }
      const fetched = data ?? []
      setEntries(fetched)
      setLoadState('ready')

      // Step 04, deliverable 8 — exactly-once lock notification, checked
      // here in the async load callback after every fetch (initial +
      // realtime): when the own entry is locked and this lock acquisition
      // (identified by locked_at) has not been notified yet, fire the
      // in-app banner + browser system notification (if permission was
      // granted) and record the acquisition in localStorage. Re-renders,
      // reconnects and realtime replays see the same locked_at and skip.
      const ownEntry = fetched.find((entry) => entry.id === ownEntryId)
      if (ownEntry?.locked_next && ownEntry.locked_at) {
        const storageKey = `${NOTIFIED_LOCK_STORAGE_PREFIX}${ownEntryId}`
        if (localStorage.getItem(storageKey) !== ownEntry.locked_at) {
          localStorage.setItem(storageKey, ownEntry.locked_at)
          setBannerVisible(true)
          if (
            typeof window !== 'undefined' &&
            'Notification' in window &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification("You're next!", {
                body: 'Please make your way over to keep your place.',
              })
            } catch {
              // System notification unavailable — the in-app banner still fired.
            }
          }
        }
      }
    }

    void load()

    // Realtime: re-fetch the waiting list on any queue_entries change.
    // Re-fetching (rather than applying payloads) keeps ordering simple and
    // correct; the payloads carry no contact data (§8). Venue changes are
    // subscribed too, so bidIncrementsCents config edits reach connected
    // clients live (step 03 acceptance criteria).
    const channel = supabase
      .channel('bidline-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'queue_entries' },
        () => {
          void load()
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'venues' },
        () => {
          void load()
        },
      )
      .subscribe()

    return () => {
      cancelled = true
      void supabase.removeChannel(channel)
    }
  }, [ownEntryId])

  // Stale/non-waiting own entry → clear silently and redirect to /
  // (deliverable 8). Runs on the initial load and on every realtime refresh.
  useEffect(() => {
    if (loadState !== 'ready') return
    if (!entries.some((entry) => entry.id === ownEntryId)) {
      localStorage.removeItem(ENTRY_ID_STORAGE_KEY)
      router.replace('/')
    }
  }, [loadState, entries, ownEntryId, router])

  // Auto-dismiss the in-app banner after 10 s (also dismissible by click).
  useEffect(() => {
    if (!bannerVisible) return
    const timer = setTimeout(() => setBannerVisible(false), 10_000)
    return () => clearTimeout(timer)
  }, [bannerVisible])

  // Step 07, deliverable 4: the 30 s re-rank clock (state above). The
  // initial `now` is set by the first load() fetch; this interval keeps it
  // fresh between fetches so credits accrue and positions drift live.
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(interval)
  }, [])

  // Step 07, deliverable 3: tapping anywhere outside the amount wrapper
  // dismisses the pinned tooltip (mobile). Clicks inside the wrapper are
  // left to the trigger button's own toggle.
  useEffect(() => {
    if (pinnedTooltipId === null) return
    function onDocumentClick(event: MouseEvent) {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-credit-tooltip]')) return
      setPinnedTooltipId(null)
    }
    document.addEventListener('click', onDocumentClick)
    return () => document.removeEventListener('click', onDocumentClick)
  }, [pinnedTooltipId])

  /**
   * Bid (step 03, deliverables 1–2; step 04 route refactor): POSTs to
   * /api/bid, which atomically increments cash_bid_cents via the
   * increment_bid RPC server-side and then runs the next-lock refresh.
   * Every click fires its own request, so rapid repeated clicks cannot
   * lose increments; the realtime subscription re-fetches and re-ranks
   * the queue live for all connected clients (deliverable 3).
   */
  async function handleBid(amountCents: number) {
    setActionError(null)
    try {
      const response = await fetch('/api/bid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: ownEntryId, amountCents }),
      })
      if (!response.ok) {
        setActionError(
          (await readApiError(response)) ??
            'Could not place the bid — please try again.',
        )
      }
    } catch {
      setActionError('Could not place the bid — please try again.')
    }
  }

  /**
   * Leave queue (step 03, deliverable 4; step 04, deliverable 7): POSTs to
   * /api/leave — the leave_queue RPC sets status = 'left', releases the
   * lock and purges contact/outbox rows server-side, then the route runs
   * the refresh so the handover locks the next entry immediately. On
   * success: localStorage is cleared and the guest is routed back to /.
   */
  async function handleLeave() {
    setActionError(null)
    setLeaving(true)
    try {
      const response = await fetch('/api/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: ownEntryId }),
      })
      if (!response.ok) {
        setActionError(
          (await readApiError(response)) ??
            'Could not leave the queue — please try again.',
        )
        setLeaving(false)
        return
      }
    } catch {
      setActionError('Could not leave the queue — please try again.')
      setLeaving(false)
      return
    }
    localStorage.removeItem(ENTRY_ID_STORAGE_KEY)
    router.replace('/')
  }

  /**
   * Accept spot (step 04, deliverable 6): POSTs to /api/accept — the
   * accept_spot RPC sets accepted_at, only for the locked, waiting entry.
   * The realtime refresh updates the panel's accepted state.
   */
  async function handleAccept() {
    setActionError(null)
    setAccepting(true)
    try {
      const response = await fetch('/api/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: ownEntryId }),
      })
      if (!response.ok) {
        setActionError(
          (await readApiError(response)) ??
            'Could not accept your spot — please try again.',
        )
      }
    } catch {
      setActionError('Could not accept your spot — please try again.')
    } finally {
      setAccepting(false)
    }
  }

  /**
   * Reject spot (step 04, deliverable 6): POSTs to /api/reject — the
   * reject_spot RPC sets status = 'left', releases the lock and purges
   * contact/outbox rows, then the route runs the refresh (handover). On
   * success: localStorage is cleared and the guest is routed back to /.
   */
  async function handleReject() {
    setActionError(null)
    setRejecting(true)
    try {
      const response = await fetch('/api/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: ownEntryId }),
      })
      if (!response.ok) {
        setActionError(
          (await readApiError(response)) ??
            'Could not reject your spot — please try again.',
        )
        setRejecting(false)
        return
      }
    } catch {
      setActionError('Could not reject your spot — please try again.')
      setRejecting(false)
      return
    }
    localStorage.removeItem(ENTRY_ID_STORAGE_KEY)
    router.replace('/')
  }

  /** Explicit permission request (step 04, deliverable 8) — button only. */
  async function handleEnableNotifications() {
    if (typeof window === 'undefined' || !('Notification' in window)) return
    try {
      const permission = await Notification.requestPermission()
      setPermissionOverride(permission)
    } catch {
      setPermissionOverride('denied')
    }
  }

  if (loadState === 'loading') {
    return <p className="text-center text-zinc-500">Loading the queue…</p>
  }

  if (loadState === 'error') {
    return (
      <p role="alert" className="text-center text-red-600 dark:text-red-400">
        Could not load the queue{error ? `: ${error}` : '.'}
      </p>
    )
  }

  if (!venue || !now) return null

  const ranked = rankEntries(entries, venue.config, now)
  const own = ranked.find((entry) => entry.id === ownEntryId)

  if (ranked.length === 0) {
    return (
      <p className="text-center text-zinc-500">
        No one is waiting — be the first!
      </p>
    )
  }

  return (
    <section className="flex flex-col gap-4">
      {/* Step 04, deliverable 8: in-app "You're next!" banner, fired exactly
          once per lock acquisition (see the check in load() above). */}
      {bannerVisible && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg bg-amber-400 px-4 py-3 font-semibold text-black dark:bg-amber-300"
        >
          <span>You&apos;re next!</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setBannerVisible(false)}
            className="rounded px-2 py-1 text-sm hover:bg-amber-500 dark:hover:bg-amber-400"
          >
            ✕
          </button>
        </div>
      )}

      {own && (
        <div className="flex flex-col gap-3 rounded-lg bg-zinc-50 p-4 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800">
          <p className="text-center text-lg font-medium text-black dark:text-zinc-50">
            You are #{own.position} —{' '}
            <span className="text-green-600 dark:text-green-400">
              {formatEuros(own.cash_bid_cents)}
            </span>{' '}
            bid
            {/* Step 07, deliverable 3: the own entry always shows the full
                breakdown inline — no tooltip required. */}
            {own.waitCreditsCents > 0 && (
              <>
                {' + '}
                <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                  <ClockIcon />
                  {formatEuros(own.waitCreditsCents)} wait credits
                </span>
              </>
            )}
          </p>
          <p className="text-center text-sm text-zinc-500">
            ({own.display_name}, party of {own.party_size})
          </p>

          {/* Step 04, deliverables 5–6: "You're next" panel while the own
              entry is locked — accepted state + Accept/Reject buttons.
              Leave-queue remains available below. */}
          {own.locked_next && (
            <div className="flex flex-col gap-2 rounded-lg bg-amber-50 p-3 ring-2 ring-amber-500 dark:bg-amber-950 dark:ring-amber-400">
              <p className="text-center font-semibold text-amber-900 dark:text-amber-100">
                You&apos;re next!
              </p>
              <p className="text-center text-sm text-amber-800 dark:text-amber-200">
                {own.accepted_at
                  ? 'Spot accepted — please make your way over.'
                  : 'Please accept or reject your spot.'}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {!own.accepted_at && (
                  <button
                    type="button"
                    onClick={() => void handleAccept()}
                    disabled={accepting}
                    className="rounded-lg bg-green-600 px-4 py-2 font-medium text-white hover:bg-green-700 disabled:opacity-50 dark:bg-green-500 dark:text-black dark:hover:bg-green-400"
                  >
                    {accepting ? 'Accepting…' : 'Accept your spot'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleReject()}
                  disabled={rejecting}
                  className="rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50 dark:bg-red-500 dark:hover:bg-red-400"
                >
                  {rejecting ? 'Rejecting…' : 'Reject your spot'}
                </button>
              </div>
            </div>
          )}

          {/* Bid buttons (step 03, deliverable 1): one per amount in
              venue.config.bidIncrementsCents, labeled in euros. Visible
              only while the guest has an active entry (own != null). */}
          <div className="flex flex-wrap justify-center gap-2">
            {venue.config.bidIncrementsCents.map((amountCents) => (
              <button
                key={amountCents}
                type="button"
                onClick={() => void handleBid(amountCents)}
                className="rounded-lg bg-green-600 px-4 py-2 font-medium text-white hover:bg-green-700 dark:bg-green-500 dark:text-black dark:hover:bg-green-400"
              >
                {formatBidLabel(amountCents)}
              </button>
            ))}
          </div>

          {/* Step 04, deliverable 8: explicit permission request — the only
              place Notification.permission is ever requested. Hidden once
              granted, denied, or the API is unavailable (banner only). */}
          {notificationPermission === 'default' && (
            <button
              type="button"
              onClick={() => void handleEnableNotifications()}
              className="mx-auto text-sm text-zinc-500 underline underline-offset-2 hover:text-zinc-800 dark:hover:text-zinc-200"
            >
              Enable notifications
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleLeave()}
            disabled={leaving}
            className="mx-auto text-sm text-zinc-500 underline underline-offset-2 hover:text-zinc-800 disabled:opacity-50 dark:hover:text-zinc-200"
          >
            {leaving ? 'Leaving…' : 'Leave queue'}
          </button>

          {actionError && (
            <p
              role="alert"
              className="text-center text-sm text-red-600 dark:text-red-400"
            >
              {actionError}
            </p>
          )}
        </div>
      )}

      <ol className="flex flex-col gap-2">
        {ranked.map((entry) => {
          const isOwn = entry.id === ownEntryId
          return (
            <li
              key={entry.id}
              className={
                isOwn
                  ? 'rounded-lg bg-zinc-100 p-3 ring-2 ring-black dark:bg-zinc-800 dark:ring-zinc-200'
                  : 'rounded-lg p-3 ring-1 ring-zinc-200 dark:ring-zinc-800'
              }
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex items-baseline gap-2">
                  <span className="w-6 text-sm tabular-nums text-zinc-500">
                    #{entry.position}
                  </span>
                  <span className="font-medium text-black dark:text-zinc-50">
                    {entry.display_name}
                  </span>
                  {isOwn && (
                    <span className="rounded bg-black px-1.5 py-0.5 text-xs font-medium text-white dark:bg-zinc-200 dark:text-black">
                      You
                    </span>
                  )}
                  {/* Step 04, deliverable 5: distinct "Next" badge on the
                      locked entry (visible to everyone). */}
                  {entry.locked_next && (
                    <span className="rounded bg-amber-500 px-1.5 py-0.5 text-xs font-semibold text-white dark:bg-amber-400 dark:text-black">
                      Next
                    </span>
                  )}
                </span>
                {/* Step 07, deliverable 3 (MASTER.md §6): cash portion
                    green; credits portion grey with a clock icon, shown
                    only when credits > 0. No permanent legend — the
                    breakdown is a tooltip on the amount (hover on PC;
                    tap opens on mobile, tapping elsewhere dismisses).
                    The own entry always shows the full breakdown inline.
                    With credits = 0 every variant renders exactly as
                    before step 07. */}
                {isOwn ? (
                  entry.waitCreditsCents > 0 ? (
                    <span className="text-right text-sm font-medium">
                      <span className="text-green-600 dark:text-green-400">
                        {formatEuros(entry.cash_bid_cents)}
                      </span>{' '}
                      bid +{' '}
                      <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                        <ClockIcon />
                        {formatEuros(entry.waitCreditsCents)} wait credits
                      </span>
                    </span>
                  ) : (
                    <span className="text-sm font-medium text-green-600 dark:text-green-400">
                      {formatEuros(entry.cash_bid_cents)}
                    </span>
                  )
                ) : entry.waitCreditsCents > 0 ? (
                  <span
                    className="relative inline-flex items-baseline"
                    data-credit-tooltip
                    onMouseEnter={() => setHoveredTooltipId(entry.id)}
                    onMouseLeave={() => setHoveredTooltipId(null)}
                  >
                    <button
                      type="button"
                      className="flex cursor-help items-baseline gap-1 text-sm font-medium"
                      onClick={() =>
                        setPinnedTooltipId((previous) =>
                          previous === entry.id ? null : entry.id,
                        )
                      }
                      aria-expanded={openTooltipId === entry.id}
                      aria-label={`Bid breakdown for ${entry.display_name}`}
                    >
                      <span className="text-green-600 dark:text-green-400">
                        {formatEuros(entry.cash_bid_cents)}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-zinc-500 dark:text-zinc-400">
                        <ClockIcon />
                        {formatEuros(entry.waitCreditsCents)}
                      </span>
                    </button>
                    {openTooltipId === entry.id && (
                      <span
                        role="tooltip"
                        className="absolute bottom-full right-0 z-10 mb-1 whitespace-nowrap rounded bg-black px-2 py-1 text-xs font-normal text-white dark:bg-zinc-200 dark:text-black"
                      >
                        {formatEuros(entry.cash_bid_cents)} bid +{' '}
                        {formatEuros(entry.waitCreditsCents)} wait credits
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-sm font-medium text-green-600 dark:text-green-400">
                    {formatEuros(entry.cash_bid_cents)}
                  </span>
                )}
              </div>
              <div className="mt-1 flex justify-between pl-8 text-sm text-zinc-500">
                <span>Party of {entry.party_size}</span>
                <span>joined {formatJoinedAt(entry.joined_at)}</span>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
