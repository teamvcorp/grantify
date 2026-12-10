import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { loginCodes, users } from './collections'
import { sendEmail } from './email'
import { renderLoginCodeEmail } from './login-code-email'
import { checkRateLimit } from './rate-limit'
import type { LoginCodePurpose } from './types'

/**
 * One-time email codes ("PIN") for two self-serve flows:
 *   login — sign in with a code instead of a password
 *   reset — prove you own the email, then choose a new password
 *
 * SECURITY MODEL (read before changing anything here)
 *  - The code is 6 digits (1,000,000 possibilities). What makes that safe is
 *    not the length but the LIMITS: one live code per email+purpose, expiry
 *    after CODE_TTL_MINUTES, at most MAX_ATTEMPTS wrong guesses before the code
 *    is dead, and the request limits below. A guess has a 5-in-a-million
 *    chance; a brute force needs a new email every 5 tries.
 *  - The code is stored HASHED (HMAC-SHA256 with AUTH_SECRET as the key), so a
 *    database read-only leak gives nothing usable.
 *  - `issueCode` NEVER reveals whether an email has an account. Callers show
 *    the same message either way.
 *  - Consumption is atomic: one findOneAndUpdate increments attempts and
 *    returns the stored hash, so two concurrent guesses can't both pass.
 *  - Requesting a new code invalidates the previous one for that purpose.
 */

export const CODE_TTL_MINUTES = 10
export const MAX_ATTEMPTS = 5
/** Codes per email per hour, and per IP per hour. Sending email costs money. */
const REQUESTS_PER_EMAIL = 5
const REQUESTS_PER_IP = 20
const REQUEST_WINDOW_SECONDS = 60 * 60

function pepper(): string {
  // AUTH_SECRET is always present where auth can run. The fallback only
  // matters for a local preview with no env file (same policy as form-token).
  return process.env.AUTH_SECRET || 'grantify-login-code-fallback'
}

export function hashCode(email: string, purpose: LoginCodePurpose, code: string): string {
  return createHmac('sha256', pepper()).update(`${purpose}:${email}:${code}`).digest('hex')
}

/** Six digits, zero-padded, from a CSPRNG (never Math.random). */
export function generateCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

export type IssueResult =
  | { ok: true }
  /** Throttled or unsendable — callers still show the generic message. */
  | { ok: false; reason: 'throttled' | 'email_unavailable' }

/**
 * Issue (and email) a code for `email`. Returns ok:true even when the email
 * has no account — the caller must not distinguish. Only an existing account
 * actually gets an email, so this can't be used to spam strangers.
 */
export async function issueCode(
  rawEmail: string,
  purpose: LoginCodePurpose,
  ip: string
): Promise<IssueResult> {
  const email = rawEmail.trim().toLowerCase()

  const [perEmail, perIp] = await Promise.all([
    checkRateLimit(`code:req:email:${purpose}:${email}`, REQUESTS_PER_EMAIL, REQUEST_WINDOW_SECONDS),
    ip !== 'unknown'
      ? checkRateLimit(`code:req:ip:${ip}`, REQUESTS_PER_IP, REQUEST_WINDOW_SECONDS)
      : Promise.resolve({ allowed: true }),
  ])
  if (!perEmail.allowed || !perIp.allowed) {
    console.warn(`[login-code] throttled ${purpose} request from ${ip}`)
    return { ok: false, reason: 'throttled' }
  }

  const user = await (await users()).findOne({ email }, { projection: { _id: 1, name: 1 } })
  // Unknown address: do the same amount of visible work, send nothing.
  if (!user) return { ok: true }

  const code = generateCode()
  const now = new Date()
  const col = await loginCodes()
  // One live code per email+purpose: replace rather than accumulate.
  await col.deleteMany({ email, purpose })
  await col.insertOne({
    email,
    purpose,
    code_hash: hashCode(email, purpose, code),
    attempts: 0,
    expires_at: new Date(now.getTime() + CODE_TTL_MINUTES * 60 * 1000),
    consumed_at: null,
    created_at: now,
    ip,
  })

  const { subject, html } = renderLoginCodeEmail({
    name: user.name ?? '',
    code,
    purpose,
    minutes: CODE_TTL_MINUTES,
  })
  try {
    await sendEmail({ to: email, subject, html })
  } catch (err) {
    console.error('[login-code] send failed:', err)
    // Don't leave a usable code behind if the email never went out.
    await col.deleteMany({ email, purpose }).catch(() => {})
    return { ok: false, reason: 'email_unavailable' }
  }
  return { ok: true }
}

/**
 * Check a code and, if right, consume it. Exactly one of the following holds
 * after the call: the code was wrong (attempts+1), the code is now consumed,
 * or there was no live code. Never throws on a bad guess.
 */
export async function consumeCode(
  rawEmail: string,
  purpose: LoginCodePurpose,
  rawCode: string
): Promise<boolean> {
  const email = rawEmail.trim().toLowerCase()
  const code = rawCode.replace(/\D/g, '')
  if (code.length !== 6) return false

  const col = await loginCodes()
  const now = new Date()
  // Atomically count the attempt against the live code (if any) and read it.
  const rec = await col.findOneAndUpdate(
    { email, purpose, consumed_at: null, expires_at: { $gt: now }, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  )
  if (!rec) return false

  const expected = Buffer.from(rec.code_hash, 'hex')
  const given = Buffer.from(hashCode(email, purpose, code), 'hex')
  const match = expected.length === given.length && timingSafeEqual(expected, given)
  if (!match) return false

  // Consume: only the request that flips consumed_at from null wins.
  const done = await col.updateOne(
    { _id: rec._id, consumed_at: null },
    { $set: { consumed_at: now } }
  )
  return done.modifiedCount === 1
}
