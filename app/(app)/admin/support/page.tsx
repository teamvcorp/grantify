import { Suspense } from 'react'
import { SupportInbox } from '@/components/admin/support-inbox'

export const metadata = { title: 'Support inbox · Admin' }

export default function AdminSupportPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <SupportInbox />
    </Suspense>
  )
}
