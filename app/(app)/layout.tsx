import { auth } from '@/lib/auth'
import { Sidebar } from '@/components/sidebar'

/**
 * Shell layout for the authenticated app surface. The sidebar is shared across
 * all routes in this group; each page renders into the scrollable main area.
 *
 * Reads the session only to decide whether to SHOW the Admin link. That is
 * cosmetic: /admin pages and /api/admin routes enforce the platform_admin
 * flag server-side themselves (app/(app)/admin/layout.tsx, lib/admin.ts).
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  const platformAdmin = session?.user?.platform_admin === true
  return (
    <div className="flex flex-1">
      <Sidebar platformAdmin={platformAdmin} />
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl p-6 md:p-8">{children}</div>
      </main>
    </div>
  )
}
