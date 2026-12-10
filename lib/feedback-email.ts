import { escapeHtml } from '@/lib/html'
import type { RenderedEmail } from '@/lib/welcome-email'

/**
 * Monthly feedback check-in, sent to each org's ADMIN users by
 * `/api/cron/feedback-emails`. Pure render function — preview with
 * `npm run email:preview:feedback -- out.html`.
 *
 * Deliberately short: three questions, reply by email or in-app Support.
 * Every dynamic value is escaped (names are customer-typed free text going
 * out under our domain). Org admins can opt out in Settings → Organization,
 * and the email says so.
 */

export interface FeedbackEmailInput {
  name: string
  orgName: string
  appUrl: string
  supportEmail: string
  /** Paid orgs get the in-app Support link; free orgs get email only. */
  canOpenSupport: boolean
}

/** Allow only http(s) origins so a misconfigured env can't produce a javascript: link. */
function safeOrigin(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '')
  return /^https?:\/\/[^\s"'<>]+$/.test(trimmed) ? trimmed : 'https://www.getgrantify.com'
}

const QUESTIONS = [
  'What has Grant OS helped you get done this month?',
  'What slowed you down or did not work the way you expected?',
  'If we could build one thing for you next, what would it be?',
] as const

export function renderFeedbackEmail(input: FeedbackEmailInput): RenderedEmail {
  const name = escapeHtml(input.name.trim() || 'there')
  const orgName = escapeHtml(input.orgName.trim())
  const origin = safeOrigin(input.appUrl)
  const appUrl = escapeHtml(origin)
  const supportEmail = escapeHtml(input.supportEmail.trim())

  const subject = 'A quick check-in from the Grant OS team'

  // Paid orgs: support address + in-app link. Free orgs: reply for feedback,
  // plus one quiet line on what the paid plans include. Never a support
  // promise to a free org.
  const supportBlock = input.canOpenSupport
    ? `<p style="margin:20px 0 0">Reply to this email, or send it through <a href="${appUrl}/support" style="color:#059669">Support</a> inside Grant OS so we can keep the conversation in one place.</p>
  <p style="margin:6px 0 0">Tech support any time: <a href="mailto:${supportEmail}" style="color:#059669">${supportEmail}</a></p>`
    : `<p style="margin:20px 0 0">Just reply to this email. It goes straight to the people building Grant OS.</p>
  <p style="margin:6px 0 0;color:#57534e">If your team wants a direct line to us, the Basic and Pro plans include tech support and in-app messaging, plus room for more teammates. You can upgrade any time from <a href="${appUrl}/settings" style="color:#57534e">Settings</a>.</p>`

  const html = `<div style="font:15px/1.55 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917;max-width:600px;margin:0 auto;padding:24px">
  <div style="margin-bottom:20px">
    <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:7px;background:#059669;color:#fff;font-weight:700">G</span>
    <span style="font-weight:600;margin-left:8px">Grant OS</span>
    <span style="color:#78716c;margin-left:6px">by Grantify</span>
  </div>

  <p>Hi ${name},</p>

  <p>Once a month we ask the teams using Grant OS${orgName ? `, including <strong>${orgName}</strong>,` : ''} three short questions. Your answers decide what we build next. A sentence each is plenty.</p>

  <ol style="padding-left:20px;margin:0">
    ${QUESTIONS.map((q) => `<li style="margin:0 0 8px 0">${escapeHtml(q)}</li>`).join('')}
  </ol>

  ${supportBlock}

  <p style="margin:24px 0 0">Thank you for building your grant pipeline with us.</p>
  <p style="margin:8px 0 0">The Grantify team</p>

  <p style="margin:28px 0 0;font-size:12px;color:#78716c">You get this because you are an admin on your organization's Grant OS account. To stop these monthly check-ins, turn off product emails in <a href="${appUrl}/settings" style="color:#78716c">Settings → Organization</a>. Grantify is a project of The VA Corp.</p>
</div>`

  const text = [
    `Hi ${input.name.trim() || 'there'},`,
    '',
    `Once a month we ask the teams using Grant OS${input.orgName.trim() ? `, including ${input.orgName.trim()},` : ''} three short questions. Your answers decide what we build next. A sentence each is plenty.`,
    '',
    ...QUESTIONS.map((q, i) => `${i + 1}. ${q}`),
    '',
    ...(input.canOpenSupport
      ? [
          `Reply to this email, or send it through Support inside Grant OS (${origin}/support) so we can keep the conversation in one place.`,
          `Tech support any time: ${input.supportEmail.trim()}`,
        ]
      : [
          'Just reply to this email. It goes straight to the people building Grant OS.',
          `If your team wants a direct line to us, the Basic and Pro plans include tech support and in-app messaging, plus room for more teammates. You can upgrade any time from Settings (${origin}/settings).`,
        ]),
    '',
    'Thank you for building your grant pipeline with us.',
    'The Grantify team',
    '',
    `You get this because you are an admin on your organization's Grant OS account. To stop these monthly check-ins, turn off product emails in Settings → Organization (${origin}/settings). Grantify is a project of The VA Corp.`,
  ].join('\n')

  return { subject, html, text }
}
