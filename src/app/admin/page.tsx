import { AdminPanel } from '@/components/admin-panel'

/**
 * Admin page (step 05). The panel is a client component: the admin key is
 * entered at runtime and verified server-side (/api/admin/verify), so this
 * page needs no request-time data access of its own.
 */
export default function AdminPage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 p-6">
      <header className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-black dark:text-zinc-50">
          Bidline admin
        </h1>
      </header>
      <AdminPanel />
    </main>
  )
}
