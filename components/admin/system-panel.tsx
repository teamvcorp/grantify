'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/catalyst/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Loader2 } from 'lucide-react'
import { readApiJson } from '@/lib/ui'
import { ADMIN_CRON_JOBS } from '@/lib/schemas'
import { ConfigDot, fmtDateTime } from './admin-shared'

interface SystemData {
  config: Record<string, boolean>
  email_error: string | null
  audit: {
    id: string
    actor_email: string
    action: string
    target: { collection: string; id: string } | null
    detail: string
    created_at: string
  }[]
}

const CONFIG_LABELS: Record<string, string> = {
  email: 'Email sending (RESEND_API_KEY + RESEND_FROM)',
  resend_from_set: 'RESEND_FROM',
  support_email_set: 'SUPPORT_EMAIL (falls back to RESEND_FROM)',
  app_url_set: 'APP_URL (falls back to getgrantify.com)',
  billing: 'Stripe (STRIPE_SECRET_KEY)',
  stripe_webhook_secret: 'STRIPE_WEBHOOK_SECRET',
  cron_secret: 'CRON_SECRET (welcome-email cron refuses without it)',
  anthropic: 'ANTHROPIC_API_KEY',
  google_auth: 'Google sign-in',
  platform_admin_bootstrap: 'PLATFORM_ADMIN_EMAILS bootstrap',
}

const JOB_LABELS: Record<(typeof ADMIN_CRON_JOBS)[number], string> = {
  'funding-stats': 'Refresh landing-page funding stats (Grants.gov)',
  'welcome-emails': 'Send pending welcome emails (up to 200)',
  'feedback-emails': 'Monthly feedback check-in to org admins (skips orgs emailed in the last 25 days)',
}

export function SystemPanel() {
  const [data, setData] = useState<SystemData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await readApiJson<SystemData>(await fetch('/api/admin/system'), 'System'))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load.')
    }
  }, [])

  useEffect(() => {
    void (async () => {
      await load()
    })()
  }, [load])

  async function run(job: (typeof ADMIN_CRON_JOBS)[number]) {
    if (job === 'welcome-emails' && !confirm('Send the welcome email to every user who has not received it yet?')) return
    if (job === 'feedback-emails' && !confirm('Send the monthly feedback check-in to every eligible org admin now?')) return
    setRunning(job)
    setResult(null)
    try {
      const res = await fetch('/api/admin/system', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job }),
      })
      const body = (await res.json().catch(() => ({}))) as { status?: number; ms?: number; result?: unknown; error?: string }
      setResult(
        res.ok
          ? `${job}: HTTP ${body.status} in ${body.ms} ms — ${JSON.stringify(body.result)}`
          : `${job} failed: ${body.error ?? `HTTP ${body.status ?? res.status}`} ${body.result ? JSON.stringify(body.result) : ''}`
      )
      await load()
    } catch (err) {
      setResult(err instanceof Error ? err.message : 'Run failed.')
    } finally {
      setRunning(null)
    }
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Configuration</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5">
              {Object.entries(data.config).map(([k, ok]) => (
                <ConfigDot key={k} ok={ok} label={CONFIG_LABELS[k] ?? k} />
              ))}
            </ul>
            {data.email_error ? (
              <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{data.email_error}</p>
            ) : null}
            <p className="mt-3 text-xs text-muted-foreground">Only presence is shown. Values never leave the server.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Scheduled jobs</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {ADMIN_CRON_JOBS.map((job) => (
              <div key={job} className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium">{job}</p>
                  <p className="text-xs text-muted-foreground">{JOB_LABELS[job]}</p>
                </div>
                <Button outline onClick={() => run(job)} disabled={running !== null}>
                  {running === job && <Loader2 className="h-4 w-4 animate-spin" />}
                  Run now
                </Button>
              </div>
            ))}
            {result && <pre className="whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{result}</pre>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Audit log</CardTitle>
        </CardHeader>
        <CardContent>
          {data.audit.length === 0 ? (
            <p className="text-sm text-muted-foreground">No admin actions yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {data.audit.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2">
                  <span className="w-36 shrink-0 text-xs text-muted-foreground">{fmtDateTime(a.created_at)}</span>
                  <span className="font-mono text-xs">{a.action}</span>
                  <span className="min-w-0 flex-1 break-words">{a.detail}</span>
                  <span className="text-xs text-muted-foreground">{a.actor_email}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
