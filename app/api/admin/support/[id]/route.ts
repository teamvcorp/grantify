import { NextResponse } from 'next/server'
import { orgs, supportMessages, supportThreads, users } from '@/lib/collections'
import { logAdminAction, parseId, requirePlatformAdmin } from '@/lib/admin'
import { AdminSupportPatch, SupportReplyInput } from '@/lib/schemas'
import { appendMessage, messageToClient, notifyCustomerOfReply, threadToClient } from '@/lib/support'

/**
 * /api/admin/support/[id]
 *   GET   → thread + messages + who opened it
 *   POST  → admin reply (marks answered, emails the opener)
 *   PATCH → set status (open / answered / closed)
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin().
 */
export const runtime = 'nodejs'

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res
  const p = parseId((await params).id)
  if (!p.ok) return p.res

  const thread = await (await supportThreads()).findOne({ _id: p.id })
  if (!thread) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const [messages, org, opener] = await Promise.all([
    (await supportMessages()).find({ thread_id: thread._id }).sort({ created_at: 1 }).toArray(),
    (await orgs()).findOne({ _id: thread.org_id }, { projection: { name: 1, plan: 1 } }),
    (await users()).findOne({ _id: thread.user_id }, { projection: { name: 1, email: 1 } }),
  ])

  return NextResponse.json({
    thread: threadToClient(thread),
    messages: messages.map(messageToClient),
    org: org ? { id: org._id!.toString(), name: org.name, plan: org.plan } : null,
    opener: opener ? { name: opener.name, email: opener.email } : null,
  })
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res
  const p = parseId((await params).id)
  if (!p.ok) return p.res

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = SupportReplyInput.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Write a reply first.' }, { status: 400 })

  const thread = await (await supportThreads()).findOne({ _id: p.id })
  if (!thread) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const msg = await appendMessage({
    thread,
    author: 'admin',
    authorId: gate.admin.userId,
    authorName: 'Grant OS team',
    body: parsed.data.body,
  })
  await logAdminAction(gate.admin, 'support.reply', `Replied on "${thread.subject}"`, {
    collection: 'support_threads',
    id: p.id.toString(),
  })

  const opener = await (await users()).findOne({ _id: thread.user_id }, { projection: { name: 1, email: 1 } })
  if (opener) {
    await notifyCustomerOfReply({ thread, toEmail: opener.email, toName: opener.name, body: parsed.data.body })
  }

  return NextResponse.json({ message: messageToClient(msg) }, { status: 201 })
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res
  const p = parseId((await params).id)
  if (!p.ok) return p.res

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = AdminSupportPatch.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid status.' }, { status: 400 })

  const col = await supportThreads()
  const thread = await col.findOne({ _id: p.id }, { projection: { subject: 1, status: 1 } })
  if (!thread) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  if (thread.status !== parsed.data.status) {
    await col.updateOne({ _id: p.id }, { $set: { status: parsed.data.status, updated_at: new Date() } })
    await logAdminAction(gate.admin, 'support.status_set', `"${thread.subject}": ${thread.status} → ${parsed.data.status}`, {
      collection: 'support_threads',
      id: p.id.toString(),
    })
  }
  return NextResponse.json({ status: parsed.data.status })
}
