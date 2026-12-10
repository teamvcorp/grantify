/**
 * Render the monthly feedback email to a file for review — no DB, no API key.
 *
 * Run:  npm run email:preview:feedback -- <output.html> [name] [orgName] [paid=1|0]
 *
 * Optional env: SUPPORT_EMAIL, APP_URL (same vars the cron reads).
 */
import { writeFileSync } from 'node:fs'
import { renderFeedbackEmail } from '../lib/feedback-email'

const [outPath, name = 'Jordan', orgName = 'Riverbend Food Bank', paid = '1'] = process.argv.slice(2)
if (!outPath) {
  console.error('usage: npm run email:preview:feedback -- <output.html> [name] [orgName] [paid=1|0]')
  process.exit(1)
}

const supportEmail = process.env.SUPPORT_EMAIL?.trim() || 'support@getgrantify.com'
const appUrl = process.env.APP_URL?.trim() || 'https://www.getgrantify.com'

const { subject, html, text } = renderFeedbackEmail({ name, orgName, appUrl, supportEmail, canOpenSupport: paid === '1' })

writeFileSync(outPath, `<!doctype html><html><head><meta charset="utf-8"><title>${subject}</title></head><body style="background:#f5f5f4">${html}</body></html>`)

console.log(`Subject: ${subject}\n`)
console.log(text)
console.log(`\nHTML written to ${outPath}`)
