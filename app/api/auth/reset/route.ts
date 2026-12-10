import { NextResponse } from 'next/server'
import { z } from 'zod'
import { users } from '@/lib/collections'
import { consumeCode } from '@/lib/login-code'
import { hashPassword } from '@/lib/password'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

/**
 * POST /api/auth/reset  { email, code, password }
 *
 * Self-serve password reset: the emailed code proves ownership of the address,
 * then the new password is set. PUBLIC by design. Wrong code → generic 400
 * (the code's own attempt counter kills it after 5 tries; an IP limit here
 * stops someone cycling through many emails).
 */
export const runtime = 'nodejs'

const Body = z.object({
  email: z.email().trim().toLowerCase(),
  code: z.string().trim().min(6).max(7),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
})

export async function POST(req: Request) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = Body.safeParse(body)
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message || 'Email, code and a new password are required.'
    return NextResponse.json({ error: msg }, { status: 400 })
  }

  const ip = await getClientIp()
  if (ip !== 'unknown') {
    const limit = await checkRateLimit(`code:reset:ip:${ip}`, 30, 15 * 60)
    if (!limit.allowed) {
      return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429 })
    }
  }

  const { email, code, password } = parsed.data
  const ok = await consumeCode(email, 'reset', code)
  if (!ok) {
    return NextResponse.json(
      { error: 'That code is wrong or has expired. Request a new one.' },
      { status: 400 }
    )
  }

  const col = await users()
  const res = await col.updateOne(
    { email },
    { $set: { password_hash: await hashPassword(password) } }
  )
  if (res.matchedCount === 0) {
    // Can't normally happen (a code is only issued for an existing account).
    return NextResponse.json({ error: 'That code is wrong or has expired.' }, { status: 400 })
  }
  return NextResponse.json({ ok: true })
}
