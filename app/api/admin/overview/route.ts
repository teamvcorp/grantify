import { NextResponse } from 'next/server'
import { getDb } from '@/lib/mongodb'
import { requirePlatformAdmin } from '@/lib/admin'
import { emailConfigured } from '@/lib/email'
import { billingConfigured } from '@/lib/stripe'

/**
 * GET /api/admin/overview — platform-wide counters for the admin home.
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin() (see lib/admin.ts).
 */
export const runtime = 'nodejs'

export async function GET() {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res

  const db = await getDb()
  const now = new Date()
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

  const [
    orgCount,
    payingOrgs,
    userCount,
    newUsersWeek,
    grantCount,
    openThreads,
    needsReply,
    welcomePending,
    welcomeSent,
    spend,
  ] = await Promise.all([
    db.collection('orgs').countDocuments(),
    db.collection('orgs').countDocuments({ plan: { $in: ['basic', 'pro'] } }),
    db.collection('users').countDocuments(),
    db.collection('users').countDocuments({ created_at: { $gte: weekAgo } }),
    db.collection('grants').countDocuments(),
    db.collection('support_threads').countDocuments({ status: { $ne: 'closed' } }),
    db.collection('support_threads').countDocuments({ status: 'open', last_author: 'user' }),
    db.collection('users').countDocuments({
      $or: [{ welcome_email_sent_at: { $exists: false } }, { welcome_email_sent_at: null }],
    }),
    db.collection('users').countDocuments({ welcome_email_sent_at: { $type: 'date' } }),
    db
      .collection('orgs')
      .aggregate<{ total: number }>([
        { $group: { _id: null, total: { $sum: { $ifNull: ['$ai_spent_cents', 0] } } } },
      ])
      .toArray(),
  ])

  return NextResponse.json({
    orgs: orgCount,
    paying_orgs: payingOrgs,
    users: userCount,
    new_users_7d: newUsersWeek,
    grants: grantCount,
    support_open: openThreads,
    support_needs_reply: needsReply,
    welcome_pending: welcomePending,
    welcome_sent: welcomeSent,
    ai_spent_cents_total: spend[0]?.total ?? 0,
    month_start: monthStart.toISOString(),
    config: { email: emailConfigured(), billing: billingConfigured(), cron_secret: Boolean(process.env.CRON_SECRET) },
  })
}
