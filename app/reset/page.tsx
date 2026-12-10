'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Input } from '@/components/catalyst/input'
import { Button } from '@/components/catalyst/button'
import { Field, Label } from '@/components/catalyst/fieldset'
import { Card, CardContent } from '@/components/ui/card'
import { Loader2, CheckCircle2 } from 'lucide-react'

/**
 * Self-serve password reset. Step 1 emails a 6-digit code (POST
 * /api/auth/code, purpose 'reset'); step 2 sends code + new password to
 * POST /api/auth/reset. No session needed; nothing here reveals whether an
 * email has an account.
 */
export default function ResetPage() {
  const [email, setEmail] = useState('')
  const [step, setStep] = useState<'email' | 'code' | 'done'>('email')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function sendCode() {
    if (!email.trim()) {
      setError('Enter your email first.')
      return
    }
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      const res = await fetch('/api/auth/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), purpose: 'reset' }),
      })
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
      if (!res.ok) throw new Error(data.error || 'Could not send a code.')
      setNote(data.message ?? 'Check your email for a 6-digit code.')
      setStep('code')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send a code.')
    } finally {
      setBusy(false)
    }
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/auth/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), code: code.replace(/\D/g, ''), password }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || 'Reset failed.')
      setStep('done')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed.')
    } finally {
      setBusy(false)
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
            <h1 className="text-xl font-semibold tracking-tight">Reset your password</h1>
            <p className="text-sm text-muted-foreground">
              {step === 'email'
                ? 'We’ll email you a 6-digit code to confirm it’s you.'
                : step === 'code'
                  ? 'Enter the code and choose a new password.'
                  : 'All set.'}
            </p>
          </div>

          {step === 'email' && (
            <div className="space-y-5">
              <Field>
                <Label>Email</Label>
                <Input
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="button" color="emerald" className="w-full" disabled={busy} onClick={sendCode}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Send me a code
              </Button>
            </div>
          )}

          {step === 'code' && (
            <form onSubmit={submitReset} className="space-y-5">
              <Field>
                <Label>Email</Label>
                <Input type="email" value={email} readOnly />
              </Field>
              <Field>
                <Label>6-digit code</Label>
                <Input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  placeholder="123456"
                  required
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </Field>
              <Field>
                <Label>New password</Label>
                <Input
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              {note && <p className="text-sm text-muted-foreground">{note}</p>}
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" color="emerald" className="w-full" disabled={busy}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Set new password
              </Button>
              <button
                type="button"
                className="w-full text-center text-sm text-muted-foreground hover:underline"
                disabled={busy}
                onClick={sendCode}
              >
                Send a new code
              </button>
            </form>
          )}

          {step === 'done' && (
            <div className="space-y-5 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
              <p className="text-sm">Your password has been changed.</p>
              <Button color="emerald" className="w-full" href="/login">
                Sign in
              </Button>
            </div>
          )}

          <p className="text-center text-sm text-muted-foreground">
            <Link href="/login" className="font-medium text-emerald-600 hover:underline">
              Back to sign in
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
