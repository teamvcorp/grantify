import { NextResponse } from 'next/server'
import type { ObjectId } from 'mongodb'
import { orgs, users } from '@/lib/collections'
import { emailConfigError, sendEmail } from '@/lib/email'
import { renderFeedbackEmail } from '@/lib/feedback-email'
import { canOpenSupport } from '@/lib/plan'
import { supportAddress } from '@/lib/support'

/**
 * GET /api/cron/feedback-emails — monthly check-in to every organization's
 * ADMIN users asking for feedback and feature requests.
 *
 * Scheduled by vercel.json (1st of the month, 15:00 UTC). Idempotent: an org
 * is claimed by stamping `feedback_email_last_sent_at` atomically BEFORE
 * sending, and is skipped if that stamp is newer than MIN_GAP_DAYS, so a
 * manual "Run now" or a retried tick never double-sends within a month.
 *
 * Skips: orgs that opted out (Settings → Organization), orgs younger than
 * NEW_ORG_GRACE_DAYS (they just got the welcome email), orgs with no admin.
 *
 * FAILURES — an org this run already tried is never re-claimed in the same
 * run (otherwise a config error would loop on the oldest org), and three
 * consecutive failed sends abort the run as a configuration problem.
 *
 * SECURITY: fails closed without CRON_SECRET (this sends mail from our
 * domain). Nothing in the request is used as input.
 */
export const runtime = 'nodejs'
export const maxDuration = 300

const ORGS_PER_RUN = 200
const SEND_SPACING_MS = 600
const MIN_GAP_DAYS = 25
const NEW_ORG_GRACE_DAYS = 7
const MAX_CONSECUTIVE_FAILURES = 3

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) {
    console.error('[feedback-emails] CRON_SECRET is not set; refusing to run.')
    return NextResponse.json({ error: 'Cron is not configured.' }, { status: 503 })
  }
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  }
  const configError = emailConfigError()
  if (configError) {
    console.error('[feedback-emails] refusing to run:', configError)
    return NextResponse.json({ error: configError }, { status: 503 })
  }

  const supportEmail = supportAddress()
  const appUrl = process.env.APP_URL?.trim() || 'https://www.getgrantify.com'
  const now = new Date()
  const gapCutoff = new Date(now.getTime() - MIN_GAP_DAYS * 24 * 60 * 60 * 1000)
  const graceCutoff = new Date(now.getTime() - NEW_ORG_GRACE_DAYS * 24 * 60 * 60 * 1000)

  const orgCol = await orgs()
  const userCol = await users()

  let orgsSent = 0
  let emailsSent = 0
  let failed = 0
  let skippedNoAdmin = 0
  let consecutiveFailures = 0
  let aborted: string | null = null
  const attempted: ObjectId[] = []

  for (let i = 0; i < ORGS_PER_RUN; i++) {
    // Claim one eligible org atomically (never one this run already tried).
    const org = await orgCol.findOneAndUpdate(
      {
        _id: { $nin: attempted },
        feedback_emails_opt_out: { $ne: true },
        created_at: { $lt: graceCutoff },
        $or: [
          { feedback_email_last_sent_at: { $exists: false } },
          { feedback_email_last_sent_at: null },
          { feedback_email_last_sent_at: { $lt: gapCutoff } },
        ],
      },
      { $set: { feedback_email_last_sent_at: now } },
      { sort: { created_at: 1 }, returnDocument: 'after', projection: { name: 1, plan: 1 } }
    )
    if (!org) break
    attempted.push(org._id!)

    const admins = await userCol
      .find({ org_id: org._id, role: 'admin', email: { $type: 'string', $regex: /@/ } }, { projection: { name: 1, email: 1 } })
      .limit(10)
      .toArray()
    if (admins.length === 0) {
      skippedNoAdmin++
      continue
    }

    let orgOk = false
    for (const admin of admins) {
      const { subject, html } = renderFeedbackEmail({
        name: admin.name,
        orgName: org.name,
        appUrl,
        supportEmail,
        canOpenSupport: canOpenSupport(org.plan),
      })
      try {
        await sendEmail({ to: admin.email, subject, html, replyTo: supportEmail || undefined })
        emailsSent++
        orgOk = true
        consecutiveFailures = 0
      } catch (err) {
        failed++
        consecutiveFailures++
        console.error('[feedback-emails] send failed for user', admin._id?.toString(), err)
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          aborted = `${MAX_CONSECUTIVE_FAILURES} consecutive send failures — check RESEND_FROM / RESEND_API_KEY.`
          console.error('[feedback-emails] aborting run:', aborted)
          break
        }
      }
      await sleep(SEND_SPACING_MS)
    }
    if (orgOk) orgsSent++
    else {
      // Nothing reached this org: release the claim so the next run (or a
      // manual run after fixing email) tries again. The `attempted` list keeps
      // THIS run from re-claiming it.
      await orgCol.updateOne({ _id: org._id }, { $set: { feedback_email_last_sent_at: null } }).catch(() => {})
    }
    if (aborted) break
  }

  return NextResponse.json(
    { orgs_sent: orgsSent, emails_sent: emailsSent, failed, skipped_no_admin: skippedNoAdmin, ...(aborted ? { aborted } : {}) },
    { status: aborted ? 502 : 200 }
  )
}
