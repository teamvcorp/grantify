import { NextResponse } from 'next/server'
import { z } from 'zod'
import { issueCode } from '@/lib/login-code'
import { getClientIp } from '@/lib/rate-limit'
import { emailConfigError } from '@/lib/email'

/**
 * POST /api/auth/code  { email, purpose: 'login' | 'reset' }
 *
 * Emails a one-time code. PUBLIC (no session) by design — it is how you get
 * back in. The response is the SAME whether or not the address has an account
 * (no enumeration), and the same when throttled (no oracle for the limit).
 * The only distinct answer is 503 when email itself is not configured, which
 * reveals nothing about any user.
 */
export const runtime = 'nodejs'

const Body = z.object({
  email: z.email().trim().toLowerCase(),
  purpose: z.enum(['login', 'reset']),
})

const GENERIC = 'If that email has an account, a 6-digit code is on its way. It expires in 10 minutes.'

export async function POST(req: Request) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = Body.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'A valid email is required.' }, { status: 400 })
  }

  const configError = emailConfigError()
  if (configError) {
    console.error('[auth/code] email not configured:', configError)
    return NextResponse.json(
      { error: 'Email sign-in is not available right now. Please use your password or contact support.' },
      { status: 503 }
    )
  }

  const ip = await getClientIp()
  const result = await issueCode(parsed.data.email, parsed.data.purpose, ip)
  if (!result.ok && result.reason === 'email_unavailable') {
    return NextResponse.json(
      { error: 'We could not send the email just now. Please try again in a minute.' },
      { status: 502 }
    )
  }
  // ok, unknown email and throttled all look identical from outside.
  return NextResponse.json({ message: GENERIC })
}
