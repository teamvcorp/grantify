import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { orgs, supportMessages, supportThreads } from '@/lib/collections'
import { SupportThreadInput } from '@/lib/schemas'
import { canOpenSupport } from '@/lib/plan'
import { checkRateLimit } from '@/lib/rate-limit'
import { notifyNewCustomerMessage, threadToClient } from '@/lib/support'
import type { SupportThread } from '@/lib/types'

/**
 * /api/support — the customer side of support messaging.
 *   GET  → this org's threads + whether this org may open new ones
 *   POST → open a new thread (paying plans only, see lib/plan.ts SUPPORT_PLANS)
 *
 * ORG-SCOPED: every read and write filters by the session's org_id.
 */
export const runtime = 'nodejs'

/** New threads per org per day — generous for real use, a ceiling for abuse. */
const THREADS_PER_DAY = 20

export async function GET() {
  const session = await auth()
  if (!session?.user?.org_id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }
  const orgId = new ObjectId(session.user.org_id)
  const [org, threads] = await Promise.all([
    (await orgs()).findOne({ _id: orgId }, { projection: { plan: 1 } }),
    (await supportThreads()).find({ org_id: orgId }).sort({ last_message_at: -1 }).limit(100).toArray(),
  ])
  const plan = org?.plan ?? 'free'
  return NextResponse.json({
    threads: threads.map(threadToClient),
    can_open: canOpenSupport(plan),
    plan,
    // Deliberately no support address here: free orgs are not offered
    // email support; the page tells them it comes with Basic/Pro.
  })
}

export async function POST(req: Request) {
  const session = await auth()
  if (!session?.user?.org_id || !session.user.id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }
  const orgId = new ObjectId(session.user.org_id)
  const userId = new ObjectId(session.user.id)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = SupportThreadInput.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' }, { status: 400 })
  }

  const org = await (await orgs()).findOne({ _id: orgId }, { projection: { name: 1, plan: 1 } })
  if (!org) return NextResponse.json({ error: 'Organization not found.' }, { status: 404 })
  if (!canOpenSupport(org.plan)) {
    return NextResponse.json(
      { error: 'Tech support and in-app messaging are included with the Basic and Pro plans.' },
      { status: 403 }
    )
  }

  const rl = await checkRateLimit(`support:new:${orgId.toString()}`, THREADS_PER_DAY, 24 * 60 * 60)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many new requests today. Please try again tomorrow.' }, { status: 429 })
  }

  const now = new Date()
  const thread: SupportThread = {
    org_id: orgId,
    user_id: userId,
    kind: parsed.data.kind,
    subject: parsed.data.subject,
    status: 'open',
    message_count: 1,
    created_at: now,
    updated_at: now,
    last_message_at: now,
    last_author: 'user',
  }
  const tRes = await (await supportThreads()).insertOne(thread)
  thread._id = tRes.insertedId

  const authorName = session.user.name ?? session.user.email ?? 'Member'
  await (await supportMessages()).insertOne({
    thread_id: thread._id,
    org_id: orgId,
    author: 'user',
    author_id: userId,
    author_name: authorName,
    body: parsed.data.body,
    created_at: now,
  })

  await notifyNewCustomerMessage({
    thread,
    orgName: org.name,
    fromName: authorName,
    fromEmail: session.user.email ?? '',
    body: parsed.data.body,
    isNew: true,
  })

  return NextResponse.json({ thread: threadToClient(thread) }, { status: 201 })
}
