import { escapeHtml } from '@/lib/html'

/**
 * Rollout welcome / thank-you email, sent once per user by
 * `/api/cron/welcome-emails`. Pure render function — no I/O — so the copy can
 * be previewed (`npm run email:preview`) without a database or an API key.
 *
 * Every dynamic value is run through `escapeHtml` because this is string-built
 * HTML sent from our domain: a user's display name is free text they typed at
 * signup, and unescaped it could inject links or markup into a message that
 * carries our sender reputation. (Same rule as the team welcome email.)
 *
 * Copy convention: the product is "Grant OS" in email copy, "Grantify" is the
 * public brand (see docs/CODEMAP.md). Edit the WHATS_NEW list as features ship;
 * the cron only ever sends this to a user ONCE, so it is a welcome, not a changelog.
 */

export interface WelcomeEmailInput {
  /** Recipient display name (free text — escaped). */
  name: string
  /** Their organization's name (free text — escaped). */
  orgName: string
  /** Public origin for links, e.g. https://www.getgrantify.com (no trailing slash). */
  appUrl: string
  /** Where replies and support requests go. Also used as the Reply-To. */
  supportEmail: string
  /**
   * Paid plan (Basic/Pro)? Only paid orgs are promised tech support and the
   * in-app Support channel. Free orgs get a feedback line and a quiet note on
   * what the paid plans include — never a support commitment.
   */
  canOpenSupport: boolean
}

export interface RenderedEmail {
  subject: string
  html: string
  /** Plain-text rendering of the same message, for previews and logs. */
  text: string
}

/** Features shipped in the current rollout, in the order we want them read. */
export const WHATS_NEW: ReadonlyArray<{ title: string; detail: string }> = [
  {
    title: 'Private-funder discovery',
    detail:
      'Discover with AI now finds foundation, state and corporate grants, verifies each one against the funder’s own page, and adds a directory of funders worth checking by hand.',
  },
  {
    title: 'Purpose portfolio builder',
    detail:
      'Paste your mission and we propose several fundable purposes, ranked by how much federal money is actually open for each.',
  },
  {
    title: 'Refresh from source',
    detail:
      'One click re-reads a tracked grant’s page and pulls in the current deadline, amounts and eligibility.',
  },
  {
    title: 'Autosave in the workspace',
    detail: 'Every answer, narrative edit and letter of intent saves as you go. No Save buttons, nothing lost.',
  },
  {
    title: 'Email a complete application',
    detail:
      'Send the full package — answers, narrative, budget and attached supporting documents — straight from the grant workspace.',
  },
]

/** Allow only http(s) origins so a misconfigured env can't produce a javascript: link. */
function safeOrigin(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '')
  return /^https?:\/\/[^\s"'<>]+$/.test(trimmed) ? trimmed : 'https://www.getgrantify.com'
}

export function renderWelcomeEmail(input: WelcomeEmailInput): RenderedEmail {
  const name = escapeHtml(input.name.trim() || 'there')
  const orgName = escapeHtml(input.orgName.trim())
  const appUrl = escapeHtml(safeOrigin(input.appUrl))
  const supportEmail = escapeHtml(input.supportEmail.trim())

  const subject = 'Welcome to Grant OS — and thank you'

  const whatsNewHtml = WHATS_NEW.map(
    (f) =>
      `<li style="margin:0 0 10px 0"><strong>${escapeHtml(f.title)}.</strong> ${escapeHtml(f.detail)}</li>`
  ).join('')

  const html = `<div style="font:15px/1.55 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917;max-width:600px;margin:0 auto;padding:24px">
  <div style="margin-bottom:20px">
    <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:7px;background:#059669;color:#fff;font-weight:700">G</span>
    <span style="font-weight:600;margin-left:8px">Grant OS</span>
    <span style="color:#78716c;margin-left:6px">by Grantify</span>
  </div>

  <p>Hi ${name},</p>

  <p>Thank you for being part of the Grant OS rollout${orgName ? ` with <strong>${orgName}</strong>` : ''}. You are using the product while we are still building it, and the feedback from early teams like yours is shaping what we ship next. We appreciate it.</p>

  ${
    input.canOpenSupport
      ? `<h3 style="font-size:16px;margin:24px 0 8px">Need help? Here is how to reach us</h3>
  <p style="margin:0 0 6px">Tech support and questions: <a href="mailto:${supportEmail}" style="color:#059669">${supportEmail}</a>, or open <a href="${appUrl}/support" style="color:#059669">Support</a> inside Grant OS.</p>
  <p style="margin:0 0 6px">Replying to this email also reaches the team.</p>`
      : `<h3 style="font-size:16px;margin:24px 0 8px">Tell us what you think</h3>
  <p style="margin:0 0 6px">Replying to this email reaches the people building Grant OS. Feedback and ideas are always welcome.</p>
  <p style="margin:0 0 6px;color:#57534e">Tech support and in-app messaging with our team are included with the Basic and Pro plans, available any time from Settings.</p>`
  }
  <p style="margin:0">Sign in any time at <a href="${appUrl}/login" style="color:#059669">${appUrl}/login</a>.</p>

  <h3 style="font-size:16px;margin:24px 0 8px">What is new in this release</h3>
  <ul style="padding-left:20px;margin:0">${whatsNewHtml}</ul>

  <h3 style="font-size:16px;margin:24px 0 8px">What is coming</h3>
  <p style="margin:0">Self-serve password reset and email invitations for teammates are next. We will send a short note when they land. We only email about product updates and support, and never more than once a month.</p>

  <p style="margin:24px 0 0">If anything is confusing, slow or wrong, tell us. A one-line reply is enough, and it goes straight to the people building Grant OS.</p>

  <p style="margin:16px 0 0">With thanks,<br>The Grantify team</p>

  <p style="margin:28px 0 0;font-size:12px;color:#78716c">You are receiving this because an account was created for you on Grant OS. Grantify is a project of The VA Corp.</p>
</div>`

  const text = [
    `Hi ${input.name.trim() || 'there'},`,
    '',
    `Thank you for being part of the Grant OS rollout${input.orgName.trim() ? ` with ${input.orgName.trim()}` : ''}. You are using the product while we are still building it, and the feedback from early teams like yours is shaping what we ship next. We appreciate it.`,
    '',
    ...(input.canOpenSupport
      ? [
          'NEED HELP? HERE IS HOW TO REACH US',
          `Tech support and questions: ${input.supportEmail.trim()}, or open Support inside Grant OS (${safeOrigin(input.appUrl)}/support).`,
          'Replying to this email also reaches the team.',
        ]
      : [
          'TELL US WHAT YOU THINK',
          'Replying to this email reaches the people building Grant OS. Feedback and ideas are always welcome.',
          'Tech support and in-app messaging with our team are included with the Basic and Pro plans, available any time from Settings.',
        ]),
    `Sign in any time at ${safeOrigin(input.appUrl)}/login`,
    '',
    'WHAT IS NEW IN THIS RELEASE',
    ...WHATS_NEW.map((f) => `- ${f.title}. ${f.detail}`),
    '',
    'WHAT IS COMING',
    'Self-serve password reset and email invitations for teammates are next. We will send a short note when they land. We only email about product updates and support, and never more than once a month.',
    '',
    'If anything is confusing, slow or wrong, tell us. A one-line reply is enough, and it goes straight to the people building Grant OS.',
    '',
    'With thanks,',
    'The Grantify team',
    '',
    'You are receiving this because an account was created for you on Grant OS. Grantify is a project of The VA Corp.',
  ].join('\n')

  return { subject, html, text }
}
