import { ObjectId } from 'mongodb'
import { supportMessages, supportThreads } from '@/lib/collections'
import { emailConfigured, sendEmail } from '@/lib/email'
import { escapeHtml } from '@/lib/html'
import type { SupportAuthor, SupportMessage, SupportThread } from '@/lib/types'

/**
 * Support messaging helpers shared by the customer routes (/api/support,
 * org-scoped) and the admin inbox (/api/admin/support, cross-org).
 *
 * SECURITY: nothing here filters by org — the CALLER passes the already-scoped
 * thread. Customer routes must load the thread with `{ _id, org_id }`; only
 * admin routes may load by `_id` alone.
 */

export function threadToClient(t: SupportThread) {
  return {
    id: t._id!.toString(),
    org_id: t.org_id.toString(),
    user_id: t.user_id.toString(),
    kind: t.kind,
    subject: t.subject,
    status: t.status,
    message_count: t.message_count,
    created_at: t.created_at.toISOString(),
    updated_at: t.updated_at.toISOString(),
    last_message_at: t.last_message_at.toISOString(),
    last_author: t.last_author,
  }
}

export function messageToClient(m: SupportMessage) {
  return {
    id: m._id!.toString(),
    author: m.author,
    author_name: m.author_name,
    body: m.body,
    created_at: m.created_at.toISOString(),
  }
}

/**
 * Append a message and update the thread's denormalized fields in one place.
 * A user reply re-opens an answered/closed thread; an admin reply marks it
 * answered. Returns the inserted message.
 */
export async function appendMessage(params: {
  thread: SupportThread
  author: SupportAuthor
  authorId: ObjectId
  authorName: string
  body: string
}): Promise<SupportMessage> {
  const now = new Date()
  const msg: SupportMessage = {
    thread_id: params.thread._id!,
    org_id: params.thread.org_id,
    author: params.author,
    author_id: params.authorId,
    author_name: params.authorName,
    body: params.body,
    created_at: now,
  }
  const res = await (await supportMessages()).insertOne(msg)
  msg._id = res.insertedId

  await (await supportThreads()).updateOne(
    { _id: params.thread._id },
    {
      $set: {
        status: params.author === 'admin' ? 'answered' : 'open',
        updated_at: now,
        last_message_at: now,
        last_author: params.author,
      },
      $inc: { message_count: 1 },
    }
  )
  return msg
}

/** Address support notifications go to: SUPPORT_EMAIL, else the RESEND_FROM address. */
export function supportAddress(): string {
  const from = process.env.RESEND_FROM ?? ''
  return process.env.SUPPORT_EMAIL?.trim() || (from.match(/<([^>]+)>/)?.[1] ?? from).trim()
}

function appOrigin(): string {
  const raw = process.env.APP_URL?.trim() ?? ''
  return /^https?:\/\/[^\s"'<>]+$/.test(raw) ? raw.replace(/\/+$/, '') : 'https://www.getgrantify.com'
}

/**
 * Best-effort notifications. Everything interpolated is escaped — subject and
 * body are customer-typed free text going out under our sending domain.
 * Never throws: a mail hiccup must not fail the message write.
 */
export async function notifyNewCustomerMessage(params: {
  thread: SupportThread
  orgName: string
  fromName: string
  fromEmail: string
  body: string
  isNew: boolean
}): Promise<void> {
  if (!emailConfigured()) return
  const to = supportAddress()
  if (!to) return
  const link = `${appOrigin()}/admin/support?thread=${params.thread._id!.toString()}`
  const subject = `${params.isNew ? 'New' : 'Reply'} · ${params.thread.kind === 'help' ? 'Help' : 'Recommendation'}: ${params.thread.subject}`
  await sendEmail({
    to,
    subject: subject.slice(0, 200),
    replyTo: params.fromEmail,
    html: `<div style="font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#111">
      <p><strong>${escapeHtml(params.fromName)}</strong> (${escapeHtml(params.fromEmail)}) at <strong>${escapeHtml(params.orgName)}</strong> wrote:</p>
      <blockquote style="border-left:3px solid #ddd;margin:0;padding:4px 12px;white-space:pre-wrap">${escapeHtml(params.body)}</blockquote>
      <p><a href="${escapeHtml(link)}">Open in the admin inbox</a></p>
    </div>`,
  }).catch((err) => console.error('[support] notify admin failed:', err))
}

export async function notifyCustomerOfReply(params: {
  thread: SupportThread
  toEmail: string
  toName: string
  body: string
}): Promise<void> {
  if (!emailConfigured()) return
  const link = `${appOrigin()}/support?thread=${params.thread._id!.toString()}`
  await sendEmail({
    to: params.toEmail,
    subject: `Re: ${params.thread.subject}`.slice(0, 200),
    replyTo: supportAddress() || undefined,
    html: `<div style="font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#111">
      <p>Hi ${escapeHtml(params.toName)},</p>
      <p>The Grant OS team replied to your request <strong>${escapeHtml(params.thread.subject)}</strong>:</p>
      <blockquote style="border-left:3px solid #059669;margin:0;padding:4px 12px;white-space:pre-wrap">${escapeHtml(params.body)}</blockquote>
      <p><a href="${escapeHtml(link)}">View and reply in Grant OS</a></p>
    </div>`,
  }).catch((err) => console.error('[support] notify customer failed:', err))
}
