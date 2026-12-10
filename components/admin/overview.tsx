'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { readApiJson } from '@/lib/ui'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatCard, ConfigDot, fmtCents } from './admin-shared'

interface Overview {
  orgs: number
  paying_orgs: number
  users: number
  new_users_7d: number
  grants: number
  support_open: number
  support_needs_reply: number
  welcome_pending: number
  welcome_sent: number
  ai_spent_cents_total: number
  config: { email: boolean; billing: boolean; cron_secret: boolean }
}

export function AdminOverview() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        setData(await readApiJson<Overview>(await fetch('/api/admin/overview'), 'Overview'))
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load.')
      }
    })()
  }, [])

  if (error) return <p className="text-sm text-destructive">{error}</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Organizations" value={data.orgs} hint={`${data.paying_orgs} on a paid plan`} />
        <StatCard label="Users" value={data.users} hint={`${data.new_users_7d} new in the last 7 days`} />
        <StatCard label="Grants tracked" value={data.grants} />
        <StatCard label="AI spend (lifetime, billed)" value={fmtCents(data.ai_spent_cents_total)} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Support</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>
              <span className="font-semibold tabular-nums">{data.support_needs_reply}</span> waiting on a reply
            </p>
            <p>
              <span className="font-semibold tabular-nums">{data.support_open}</span> not closed
            </p>
            <Link href="/admin/support" className="text-primary underline-offset-2 hover:underline">
              Open the inbox
            </Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Welcome emails</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>
              <span className="font-semibold tabular-nums">{data.welcome_sent}</span> sent
            </p>
            <p>
              <span className="font-semibold tabular-nums">{data.welcome_pending}</span> pending (daily cron)
            </p>
            <Link href="/admin/system" className="text-primary underline-offset-2 hover:underline">
              Run the cron now
            </Link>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Configuration</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-1">
            <ConfigDot ok={data.config.email} label="Email (Resend)" />
            <ConfigDot ok={data.config.billing} label="Billing (Stripe)" />
            <ConfigDot ok={data.config.cron_secret} label="CRON_SECRET" />
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}
