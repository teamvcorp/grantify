import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import { AdminNav } from '@/components/admin/admin-nav'

/**
 * Platform admin area. SERVER-SIDE GATE: anyone without the platform_admin
 * flag is sent to the dashboard — the sidebar link being hidden is not the
 * protection, this is (plus requirePlatformAdmin() on every /api/admin route).
 *
 * platform_admin is NOT the org `role`: a customer's org admin does not pass.
 */
export const dynamic = 'force-dynamic'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  if (!session?.user) redirect('/login')
  if (session.user.platform_admin !== true) redirect('/dashboard')

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Platform admin</p>
          <h1 className="text-2xl font-semibold tracking-tight">Grantify operations</h1>
        </div>
        <AdminNav />
      </div>
      {children}
    </div>
  )
}
