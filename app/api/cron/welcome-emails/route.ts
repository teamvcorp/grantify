import { NextResponse } from 'next/server'
import type { ObjectId } from 'mongodb'
import { orgs, users } from '@/lib/collections'
import { emailConfigError, sendEmail } from '@/lib/email'
import { renderWelcomeEmail } from '@/lib/welcome-email'
import { canOpenSupport } from '@/lib/plan'
import type { Org } from '@/lib/types'

/**
 * GET /api/cron/welcome-emails — daily sweep (14:00 UTC) that sends the rollout welcome /
 * thank-you email to every user who has not received it yet.
 *
 * Scheduled by vercel.json. Idempotent and safe to re-run: each user is sent
 * the email exactly once, tracked by `users.welcome_email_sent_at`.
 *
 * SECURITY — differs from /api/cron/funding-stats on purpose:
 *   - This route FAILS CLOSED when CRON_SECRET is unset (503). funding-stats
 *     fails open (open finding F11) because the worst case there is a wasted
 *     Grants.gov call; here the worst case is a stranger triggering outbound
 *     mail from our domain. Vercel sends `Authorization: Bearer <CRON_SECRET>`.
 *   - Nothing in the request is used as input: recipients come from the DB,
 *     links come from APP_URL. There is no way to steer the content.
 *
 * CONCURRENCY — Vercel can overlap a slow run with the next tick. Each
 * user is CLAIMED with an atomic findOneAndUpdate before sending, so two runs
 * can never both send to the same address. A claim expires after CLAIM_TTL_MS,
 * so a run that crashed mid-send is retried on the next tick rather than
 * stranding that user forever.
 *
 * FAILURES — a failed send KEEPS its claim (retried on a later run once the
 * claim is stale), and this run never re-attempts an id it already tried.
 * Releasing the claim immediately was a bug: the loop re-claimed the same
 * oldest user and hammered Resend ~200 times in one run. Three consecutive
 * failures abort the run — that pattern means configuration (bad sender,
 * revoked key), not a bad address.
 *
 * RATE — Resend's default limit is 2 requests/second, so sends are spaced and
 * capped per run. A larger backlog drains over successive daily runs.
 */
export const runtime = 'nodejs'
export const maxDuration = 300

const BATCH_SIZE = 200
const SEND_SPACING_MS = 600
const CLAIM_TTL_MS = 15 * 60 * 1000
const MAX_CONSECUTIVE_FAILURES = 3

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) {
    console.error('[welcome-emails] CRON_SECRET is not set; refusing to run.')
    return NextResponse.json({ error: 'Cron is not configured.' }, { status: 503 })
  }
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  }
  const configError = emailConfigError()
  if (configError) {
    console.error('[welcome-emails] refusing to run:', configError)
    return NextResponse.json({ error: configError }, { status: 503 })
  }

  // Support contact: SUPPORT_EMAIL if set, else the bare address inside
  // RESEND_FROM ("Grant OS <grants@example.com>" → grants@example.com).
  const from = process.env.RESEND_FROM ?? ''
  const supportEmail =
    process.env.SUPPORT_EMAIL?.trim() || (from.match(/<([^>]+)>/)?.[1] ?? from).trim()
  const appUrl = process.env.APP_URL?.trim() || 'https://www.getgrantify.com'

  const userCol = await users()
  const orgCol = await orgs()
  const orgCache = new Map<string, Org | null>()

  let sent = 0
  let failed = 0
  let consecutiveFailures = 0
  let aborted: string | null = null
  const now = Date.now()
  const attempted: ObjectId[] = []

  for (let i = 0; i < BATCH_SIZE; i++) {
    // Atomically claim the oldest unsent, unclaimed (or stale-claimed) user
    // that this run has not already tried.
    const user = await userCol.findOneAndUpdate(
      {
        _id: { $nin: attempted },
        $or: [{ welcome_email_sent_at: { $exists: false } }, { welcome_email_sent_at: null }],
        $and: [
          {
            $or: [
              { welcome_email_claimed_at: { $exists: false } },
              { welcome_email_claimed_at: null },
              { welcome_email_claimed_at: { $lt: new Date(now - CLAIM_TTL_MS) } },
            ],
          },
        ],
        email: { $type: 'string', $regex: /@/ },
      },
      { $set: { welcome_email_claimed_at: new Date() } },
      { sort: { created_at: 1 }, returnDocument: 'after' }
    )
    if (!user) break
    attempted.push(user._id!)

    const orgKey = user.org_id.toString()
    if (!orgCache.has(orgKey)) {
      orgCache.set(orgKey, await orgCol.findOne({ _id: user.org_id }))
    }
    const org = orgCache.get(orgKey)

    const { subject, html } = renderWelcomeEmail({
      name: user.name,
      orgName: org?.name ?? '',
      appUrl,
      supportEmail,
      // Free orgs are not promised tech support — see lib/welcome-email.ts.
      canOpenSupport: canOpenSupport(org?.plan ?? 'free'),
    })

    try {
      await sendEmail({ to: user.email, subject, html, replyTo: supportEmail })
      await userCol.updateOne(
        { _id: user._id },
        { $set: { welcome_email_sent_at: new Date() }, $unset: { welcome_email_claimed_at: '' } }
      )
      sent++
      consecutiveFailures = 0
    } catch (err) {
      failed++
      consecutiveFailures++
      // The claim is deliberately LEFT IN PLACE: it goes stale after
      // CLAIM_TTL_MS and a later run retries. Log server-side only; never echo
      // the provider error (it may name our sending domain/config).
      console.error('[welcome-emails] send failed for user', user._id?.toString(), err)
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        aborted = `${MAX_CONSECUTIVE_FAILURES} consecutive send failures — check RESEND_FROM / RESEND_API_KEY.`
        console.error('[welcome-emails] aborting run:', aborted)
        break
      }
    }

    if (i < BATCH_SIZE - 1) await sleep(SEND_SPACING_MS)
  }

  const remaining = await userCol.countDocuments({
    $or: [{ welcome_email_sent_at: { $exists: false } }, { welcome_email_sent_at: null }],
  })

  return NextResponse.json({ sent, failed, remaining, ...(aborted ? { aborted } : {}) }, { status: aborted ? 502 : 200 })
}
