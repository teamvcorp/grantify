'use client'

import { useActionState, useState } from 'react'
import Link from 'next/link'
import { Input } from '@/components/catalyst/input'
import { Button } from '@/components/catalyst/button'
import { Field, Label } from '@/components/catalyst/fieldset'
import { Card, CardContent } from '@/components/ui/card'
import { Loader2 } from 'lucide-react'
import { authenticate, authenticateWithCode } from './actions'

/**
 * Sign in with a password, or with a 6-digit code emailed to you ("PIN").
 * The code flow is two steps: request (POST /api/auth/code) then submit the
 * code through the same Credentials provider the password uses.
 */
export default function LoginPage() {
  const [mode, setMode] = useState<'password' | 'code'>('password')
  const [pwError, pwAction, pwPending] = useActionState(authenticate, undefined)
  const [codeError, codeAction, codePending] = useActionState(authenticateWithCode, undefined)

  // Code flow state.
  const [email, setEmail] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendNote, setSendNote] = useState<string | null>(null)

  async function sendCode() {
    if (!email.trim()) {
      setSendNote('Enter your email first.')
      return
    }
    setSending(true)
    setSendNote(null)
    try {
      const res = await fetch('/api/auth/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), purpose: 'login' }),
      })
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
      if (!res.ok) throw new Error(data.error || 'Could not send a code.')
      setCodeSent(true)
      setSendNote(data.message ?? 'Check your email for a 6-digit code.')
    } catch (err) {
      setSendNote(err instanceof Error ? err.message : 'Could not send a code.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <CardContent className="space-y-6 py-8">
          <div className="space-y-2 text-center">
            <span className="mx-auto grid h-9 w-9 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
              G
            </span>
            <h1 className="text-xl font-semibold tracking-tight">Grantify</h1>
            <p className="text-sm text-muted-foreground">Sign in to your workspace</p>
          </div>

          {mode === 'password' ? (
            <form action={pwAction} className="space-y-5">
              <Field>
                <Label>Email</Label>
                <Input name="email" type="email" autoComplete="email" required />
              </Field>
              <Field>
                <Label>Password</Label>
                <Input name="password" type="password" autoComplete="current-password" required />
              </Field>

              {pwError && <p className="text-sm text-red-600">{pwError}</p>}

              <Button type="submit" color="emerald" className="w-full" disabled={pwPending}>
                {pwPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Sign in
              </Button>

              <div className="flex items-center justify-between text-sm">
                <button
                  type="button"
                  className="font-medium text-emerald-600 hover:underline"
                  onClick={() => setMode('code')}
                >
                  Email me a code instead
                </button>
                <Link href="/reset" className="text-muted-foreground hover:underline">
                  Forgot password?
                </Link>
              </div>
            </form>
          ) : (
            <form action={codeAction} className="space-y-5">
              <Field>
                <Label>Email</Label>
                <Input
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  readOnly={codeSent}
                />
              </Field>

              {!codeSent ? (
                <>
                  {sendNote && <p className="text-sm text-muted-foreground">{sendNote}</p>}
                  <Button type="button" color="emerald" className="w-full" disabled={sending} onClick={sendCode}>
                    {sending && <Loader2 className="h-4 w-4 animate-spin" />}
                    Send me a code
                  </Button>
                </>
              ) : (
                <>
                  <Field>
                    <Label>6-digit code</Label>
                    <Input
                      name="code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9 ]{6,7}"
                      maxLength={7}
                      placeholder="123456"
                      required
                      autoFocus
                    />
                  </Field>
                  {sendNote && <p className="text-sm text-muted-foreground">{sendNote}</p>}
                  {codeError && <p className="text-sm text-red-600">{codeError}</p>}
                  <Button type="submit" color="emerald" className="w-full" disabled={codePending}>
                    {codePending && <Loader2 className="h-4 w-4 animate-spin" />}
                    Sign in
                  </Button>
                  <button
                    type="button"
                    className="w-full text-center text-sm text-muted-foreground hover:underline"
                    disabled={sending}
                    onClick={sendCode}
                  >
                    {sending ? 'Sending…' : 'Send a new code'}
                  </button>
                </>
              )}

              <button
                type="button"
                className="w-full text-center text-sm font-medium text-emerald-600 hover:underline"
                onClick={() => {
                  setMode('password')
                  setCodeSent(false)
                  setSendNote(null)
                }}
              >
                Use my password instead
              </button>
            </form>
          )}

          <p className="text-center text-sm text-muted-foreground">
            New to Grantify?{' '}
            <Link href="/register" className="font-medium text-emerald-600 hover:underline">
              Create an account
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
