import type { Metadata } from 'next'
import { WaitingScreen } from '@/components/waiting-screen'

export const metadata: Metadata = {
  title: 'Bidline — Waiting',
}

/**
 * Waiting screen route (step 02, deliverable 6). The screen itself is a
 * client component: it needs localStorage (own-entry id) and a live
 * Supabase Realtime subscription, neither of which exists on the server.
 */
export default function WaitingPage() {
  return <WaitingScreen />
}
