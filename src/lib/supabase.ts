/**
 * Supabase client helpers (step 01, deliverable 8).
 *
 * - createBrowserSupabaseClient(): Client Components ('use client').
 * - createServerSupabaseClient(): Server Components / Route Handlers.
 * - createServiceRoleSupabaseClient(): SERVER ONLY — admin routes (step 05+).
 *   Never import this module's service-role helper from client code; the
 *   service-role key must never reach the browser bundle.
 *
 * NOTE: NEXT_PUBLIC_* vars are read with static dot notation so Next.js can
 * inline them into the browser bundle.
 */

import { createBrowserClient, createServerClient } from '@supabase/ssr'
import { createClient as createSupabaseJsClient } from '@supabase/supabase-js'

function assertEnv(value: string | undefined, name: string): string {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

/** Browser client — for Client Components only. */
export function createBrowserSupabaseClient() {
  const url = assertEnv(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    'NEXT_PUBLIC_SUPABASE_URL',
  )
  const anonKey = assertEnv(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  )
  return createBrowserClient(url, anonKey)
}

/**
 * Server client — for Server Components and Route Handlers.
 * Uses the async cookies() API (Next.js 16). Cookie writes attempted from a
 * Server Component are safely ignored; session refresh belongs in Route
 * Handlers / proxy (added in later steps when auth needs it).
 */
export async function createServerSupabaseClient() {
  const { cookies } = await import('next/headers')
  const cookieStore = await cookies()

  const url = assertEnv(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    'NEXT_PUBLIC_SUPABASE_URL',
  )
  const anonKey = assertEnv(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  )

  return createServerClient(url, anonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          )
        } catch {
          // Called from a Server Component — cookie writes are not allowed
          // there and can be ignored for now.
        }
      },
    },
  })
}

/**
 * Service-role client — SERVER ONLY (admin routes from step 05).
 * Bypasses RLS. Throws if invoked in a browser context.
 */
export function createServiceRoleSupabaseClient() {
  if (typeof window !== 'undefined') {
    throw new Error('createServiceRoleSupabaseClient is server-only')
  }
  const url = assertEnv(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    'NEXT_PUBLIC_SUPABASE_URL',
  )
  const serviceRoleKey = assertEnv(
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    'SUPABASE_SERVICE_ROLE_KEY',
  )
  return createSupabaseJsClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}
