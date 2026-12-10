import { Resend } from 'resend'

/**
 * Resend email client — BUILD-SAFE (lazy, like the Mongo/Anthropic/Stripe clients).
 * Reads RESEND_API_KEY only at call time so a missing key can't throw during
 * `next build`. Until both RESEND_API_KEY and RESEND_FROM are set,
 * `emailConfigured()` is false and senders should no-op or 503. Server-only.
 *
 * RESEND_FROM must use a domain verified in Resend (e.g. "Grant OS <grants@fyht4.com>").
 */

let client: Resend | undefined

/**
 * Resend accepts exactly `email@domain` or `Name <email@domain>`. A value
 * pasted into a dashboard WITH quotes, or missing the angle brackets, fails
 * every send with "Invalid `from` field" — so validate once, up front, and
 * report it clearly instead of discovering it one rejected email at a time.
 */
const ADDR = String.raw`[^\s<>@"]+@[^\s<>@"]+\.[^\s<>@"]+`
// Either a bare address, an address in angle brackets, or "Display Name <address>".
// A display name WITHOUT angle brackets is rejected — Resend rejects it too.
const FROM_RE = new RegExp(String.raw`^(?:${ADDR}|<${ADDR}>|[^<>"\r\n]+\s<${ADDR}>)$`)

export function emailFromValid(from = process.env.RESEND_FROM ?? ''): boolean {
  const v = from.trim()
  if (!v || /^["']|["']$/.test(v)) return false
  // Either a bare address, or Name <address> with matching brackets.
  if (v.includes('<') !== v.includes('>')) return false
  return FROM_RE.test(v)
}

/** Null when email can send; otherwise a short, non-secret reason. */
export function emailConfigError(): string | null {
  if (!process.env.RESEND_API_KEY) return 'RESEND_API_KEY is not set.'
  if (!process.env.RESEND_FROM) return 'RESEND_FROM is not set.'
  if (!emailFromValid()) {
    return 'RESEND_FROM must look like "Name <email@domain>" or "email@domain", with no surrounding quotes.'
  }
  return null
}

export function emailConfigured(): boolean {
  return emailConfigError() === null
}

function getResend(): Resend {
  if (!process.env.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is not set. Email is not configured.')
  }
  if (!client) client = new Resend(process.env.RESEND_API_KEY)
  return client
}

export interface EmailAttachment {
  filename: string
  content: Buffer
  contentType?: string
}

export interface SendEmailOptions {
  to: string | string[]
  subject: string
  html: string
  replyTo?: string
  attachments?: EmailAttachment[]
}

/** Send an email via Resend. Throws on a missing FROM or a provider error. */
export async function sendEmail(opts: SendEmailOptions): Promise<void> {
  const from = process.env.RESEND_FROM
  if (!from) throw new Error('RESEND_FROM is not set.')

  const { error } = await getResend().emails.send({
    from,
    to: Array.isArray(opts.to) ? opts.to : [opts.to],
    subject: opts.subject,
    html: opts.html,
    replyTo: opts.replyTo,
    attachments: opts.attachments?.map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
    })),
  })
  if (error) {
    throw new Error(error.message || 'Email send failed.')
  }
}
