import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { orgs, supportMessages, supportThreads } from '@/lib/collections'
import { SupportReplyInput } from '@/lib/schemas'
import { checkRateLimit } from '@/lib/rate-limit'
import { appendMessage, messageToClient, notifyNewCustomerMessage, threadToClient } from '@/lib/support'

/**
 * /api/support/[id] — one of THIS org's threads.
 *   GET  → thread + messages
 *   POST → customer reply (re-opens the thread)
 *
 * ORG-SCOPED: the thread is always loaded with { _id, org_id } so a guessed
 * id from another org 404s identically to a missing one.
 */
export const runtime = 'nodejs'

const REPLIES_PER_HOUR = 60

async function loadScoped(id: string, orgId: ObjectId) {
  if (!ObjectId.isValid(id)) return null
  return (await supportThreads()).findOne({ _id: new ObjectId(id), org_id: orgId })
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user?.org_id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }
  const { id } = await params
  const orgId = new ObjectId(session.user.org_id)
  const thread = await loadScoped(id, orgId)
  if (!thread) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const messages = await (await supportMessages())
    .find({ thread_id: thread._id, org_id: orgId })
    .sort({ created_at: 1 })
    .toArray()
  return NextResponse.json({ thread: threadToClient(thread), messages: messages.map(messageToClient) })
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user?.org_id || !session.user.id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }
  const { id } = await params
  const orgId = new ObjectId(session.user.org_id)
  const thread = await loadScoped(id, orgId)
  if (!thread) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = SupportReplyInput.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Write a message first.' }, { status: 400 })
  }

  const rl = await checkRateLimit(`support:reply:${orgId.toString()}`, REPLIES_PER_HOUR, 60 * 60)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many messages. Please slow down.' }, { status: 429 })
  }

  const authorName = session.user.name ?? session.user.email ?? 'Member'
  const msg = await appendMessage({
    thread,
    author: 'user',
    authorId: new ObjectId(session.user.id),
    authorName,
    body: parsed.data.body,
  })

  const org = await (await orgs()).findOne({ _id: orgId }, { projection: { name: 1 } })
  await notifyNewCustomerMessage({
    thread,
    orgName: org?.name ?? '',
    fromName: authorName,
    fromEmail: session.user.email ?? '',
    body: parsed.data.body,
    isNew: false,
  })

  return NextResponse.json({ message: messageToClient(msg) }, { status: 201 })
}
