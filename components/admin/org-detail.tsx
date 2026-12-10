'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/catalyst/button'
import { Badge } from '@/components/catalyst/badge'
import { Input } from '@/components/catalyst/input'
import { Select } from '@/components/catalyst/select'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { readApiJson } from '@/lib/ui'
import { USER_ROLES } from '@/lib/schemas'
import { fmtCents, fmtDate, fmtDateTime, planColor, StatCard } from './admin-shared'
import { statusColor, type ThreadSummary } from '@/components/support/support-shared'

interface Detail {
  org: {
    id: string
    name: string
    ein: string
    plan: string
    ai_credits_cents: number
    ai_spent_cents: number
    ai_instructions_set: boolean
    stripe_customer_id: string | null
    stripe_subscription_id: string | null
    plan_expires_at: string | null
    created_at: string
    grant_count: number
    purpose_count: number
  }
  members: {
    id: string
    email: string
    name: string
    role: string
    platform_admin: boolean
    last_login: string | null
    created_at: string
    welcome_email_sent_at: string | null
  }[]
  threads: ThreadSummary[]
}

export function OrgDetail({ id }: { id: string }) {
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Plan / credits form
  const [plan, setPlan] = useState('')
  const [delta, setDelta] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const d = await readApiJson<Detail>(await fetch(`/api/admin/orgs/${id}`), 'Organization')
      setData(d)
      setPlan(d.org.plan)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load.')
    }
  }, [id])

  useEffect(() => {
    void (async () => {
      await load()
    })()
  }, [load])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!data) return
    const cents = delta.trim() ? Math.round(parseFloat(delta) * 100) : undefined
    if (delta.trim() && (cents === undefined || Number.isNaN(cents))) {
      setMsg('Enter a dollar amount like 5 or -2.50.')
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(`/api/admin/orgs/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plan: plan !== data.org.plan ? plan : undefined,
          credits_delta_cents: cents && cents !== 0 ? cents : undefined,
          reason,
        }),
      })
      await readApiJson(res, 'Save')
      setDelta('')
      setReason('')
      setMsg('Saved and logged.')
      await load()
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  async function setRole(userId: string, role: string) {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      })
      await readApiJson(res, 'Role')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change role.')
    }
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>
  const { org } = data
  const dirty = plan !== org.plan || delta.trim() !== ''

  return (
    <div className="space-y-6">
      <Link href="/admin/orgs" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> All organizations
      </Link>

      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold">{org.name}</h2>
        <Badge color={planColor(org.plan)} className="capitalize">{org.plan}</Badge>
        {org.ein && <span className="text-sm text-muted-foreground">EIN {org.ein}</span>}
        <span className="text-sm text-muted-foreground">since {fmtDate(org.created_at)}</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="AI credits" value={fmtCents(org.ai_credits_cents)} hint={`${fmtCents(org.ai_spent_cents)} spent lifetime`} />
        <StatCard label="Members" value={data.members.length} />
        <StatCard label="Purposes" value={org.purpose_count} />
        <StatCard label="Grants" value={org.grant_count} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Plan &amp; credits</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={save} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="plan">Plan override</Label>
                  <Select id="plan" value={plan} onChange={(e) => setPlan(e.target.value)} className="capitalize">
                    <option value="free">Free</option>
                    <option value="basic">Basic</option>
                    <option value="pro">Pro</option>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Stripe events will re-sync this if the org has a live subscription.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="delta">Adjust credits ($)</Label>
                  <Input id="delta" inputMode="decimal" placeholder="e.g. 10 or -2.50" value={delta} onChange={(e) => setDelta(e.target.value)} />
                  <p className="text-xs text-muted-foreground">Positive grants credit, negative deducts. Max $1,000 per change.</p>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reason">Reason (audit log)</Label>
                <Input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why this change is being made" required />
              </div>
              {msg && <p className="text-sm text-muted-foreground">{msg}</p>}
              <Button type="submit" color="emerald" disabled={busy || !dirty || reason.trim().length < 3}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Save change
              </Button>
            </form>
            <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <dt>Stripe customer</dt>
              <dd className="font-mono">{org.stripe_customer_id ?? '—'}</dd>
              <dt>Subscription</dt>
              <dd className="font-mono">{org.stripe_subscription_id ?? '—'}</dd>
              <dt>AI instructions</dt>
              <dd>{org.ai_instructions_set ? 'set' : 'not set'}</dd>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Members</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {data.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {m.name}
                      {m.platform_admin && <Badge color="purple" className="ml-2">platform admin</Badge>}
                    </p>
                    <p className="truncate text-sm text-muted-foreground">{m.email}</p>
                    <p className="text-xs text-muted-foreground">
                      last login {fmtDateTime(m.last_login)} · welcome {m.welcome_email_sent_at ? 'sent' : 'pending'}
                    </p>
                  </div>
                  <Select value={m.role} onChange={(e) => setRole(m.id, e.target.value)} aria-label="Org role" className="w-28 capitalize">
                    {USER_ROLES.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </Select>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent support</CardTitle>
        </CardHeader>
        <CardContent>
          {data.threads.length === 0 ? (
            <p className="text-sm text-muted-foreground">No support threads.</p>
          ) : (
            <ul className="divide-y">
              {data.threads.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-4 py-2">
                  <Link href={`/admin/support?thread=${t.id}`} className="truncate text-sm text-primary underline-offset-2 hover:underline">
                    {t.subject}
                  </Link>
                  <Badge color={statusColor(t.status)} className="capitalize">{t.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
