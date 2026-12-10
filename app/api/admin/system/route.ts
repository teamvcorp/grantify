import { NextResponse } from 'next/server'
import { adminAudit } from '@/lib/collections'
import { logAdminAction, requirePlatformAdmin } from '@/lib/admin'
import { emailConfigError, emailConfigured } from '@/lib/email'
import { billingConfigured } from '@/lib/stripe'
import { AdminCronRun } from '@/lib/schemas'
import { GET as runFundingStats } from '@/app/api/cron/funding-stats/route'
import { GET as runWelcomeEmails } from '@/app/api/cron/welcome-emails/route'
import { GET as runFeedbackEmails } from '@/app/api/cron/feedback-emails/route'

/**
 * /api/admin/system
 *   GET  → configuration status (never values) + recent audit log
 *   POST → run a cron job now ({ job })
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin().
 *
 * "Run now" calls the cron route HANDLERS directly (they are plain functions)
 * with the same Bearer header Vercel would send, so the cron's own auth check
 * still runs and there is no self-HTTP round trip through deployment
 * protection. If CRON_SECRET is unset the welcome-emails job refuses, exactly
 * as it would on schedule — the response is passed through so you see why.
 */
export const runtime = 'nodejs'
export const maxDuration = 300

export async function GET() {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res

  const audit = await (await adminAudit()).find({}).sort({ created_at: -1 }).limit(100).toArray()

  return NextResponse.json({
    config: {
      email: emailConfigured(),
      resend_from_set: Boolean(process.env.RESEND_FROM),
      support_email_set: Boolean(process.env.SUPPORT_EMAIL),
      app_url_set: Boolean(process.env.APP_URL),
      billing: billingConfigured(),
      stripe_webhook_secret: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
      cron_secret: Boolean(process.env.CRON_SECRET),
      anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
      google_auth: Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET),
      platform_admin_bootstrap: Boolean(process.env.PLATFORM_ADMIN_EMAILS),
    },
    // Why email is off, in words (never values) — e.g. a malformed RESEND_FROM.
    email_error: emailConfigError(),
    audit: audit.map((a) => ({
      id: a._id!.toString(),
      actor_email: a.actor_email,
      action: a.action,
      target: a.target ?? null,
      detail: a.detail,
      created_at: a.created_at.toISOString(),
    })),
  })
}

export async function POST(req: Request) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = AdminCronRun.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Unknown job.' }, { status: 400 })

  const secret = process.env.CRON_SECRET ?? ''
  const fake = new Request(new URL(`/api/cron/${parsed.data.job}`, req.url), {
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  })

  const started = Date.now()
  const runners = {
    'funding-stats': runFundingStats,
    'welcome-emails': runWelcomeEmails,
    'feedback-emails': runFeedbackEmails,
  } as const
  const res = await runners[parsed.data.job](fake)
  const result = await res.json().catch(() => ({}))
  await logAdminAction(gate.admin, 'cron.run', `${parsed.data.job} → HTTP ${res.status} ${JSON.stringify(result).slice(0, 200)}`)

  return NextResponse.json({ job: parsed.data.job, status: res.status, ms: Date.now() - started, result }, { status: res.ok ? 200 : 502 })
}
