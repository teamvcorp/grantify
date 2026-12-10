import { escapeHtml } from '@/lib/html'
import type { LoginCodePurpose } from './types'

/**
 * The one-time code email. Pure render — no I/O. Every value is escaped
 * (the name is free text the user typed at signup; the code is digits but is
 * escaped anyway so this function has one rule, not two).
 *
 * The copy deliberately says what to do if you did NOT request the code: a
 * stranger typing your email into the form is the one way this email reaches
 * someone who didn't ask for it.
 */
export function renderLoginCodeEmail(input: {
  name: string
  code: string
  purpose: LoginCodePurpose
  minutes: number
}): { subject: string; html: string; text: string } {
  const name = escapeHtml(input.name.trim() || 'there')
  const code = escapeHtml(input.code)
  const minutes = input.minutes
  const isReset = input.purpose === 'reset'
  const subject = isReset ? `${input.code} is your Grant OS password reset code` : `${input.code} is your Grant OS sign-in code`
  const what = isReset ? 'reset your password' : 'sign in'

  const text = [
    `Hi ${input.name.trim() || 'there'},`,
    '',
    `Your code to ${what} is: ${input.code}`,
    `It expires in ${minutes} minutes and works once.`,
    '',
    `If you didn't ask to ${what}, you can ignore this email — nothing changes without the code.`,
    '',
    'The Grant OS team',
  ].join('\n')

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f6f5f3;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;border:1px solid #e7e5e4">
    <p style="margin:0 0 16px">Hi ${name},</p>
    <p style="margin:0 0 8px">Your code to ${what}:</p>
    <p style="margin:0 0 20px;font-size:32px;letter-spacing:8px;font-weight:600;font-variant-numeric:tabular-nums">${code}</p>
    <p style="margin:0 0 16px;color:#57534e">It expires in ${minutes} minutes and works once.</p>
    <p style="margin:0;color:#57534e;font-size:14px">If you didn&#39;t ask to ${what}, you can ignore this email &mdash; nothing changes without the code.</p>
    <p style="margin:24px 0 0;color:#78716c;font-size:13px">The Grant OS team</p>
  </div>
</body></html>`

  return { subject, html, text }
}
