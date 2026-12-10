import { Suspense } from 'react'
import { SupportCenter } from '@/components/support/support-center'

export const metadata = { title: 'Support' }

export default function SupportPage() {
  // SupportCenter reads ?thread= via useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <SupportCenter />
    </Suspense>
  )
}
