'use server'

import { AuthError } from 'next-auth'
import { signIn } from '@/lib/auth'

/**
 * Server actions backing the login form. Each returns an error string for the
 * UI on failure; on success `signIn` throws a NEXT_REDIRECT we must let
 * propagate. Both paths end in the same Credentials provider (lib/auth.ts),
 * which enforces throttling and never reveals whether the email exists.
 */

/** Email + password. */
export async function authenticate(
  _prevState: string | undefined,
  formData: FormData
): Promise<string | undefined> {
  try {
    await signIn('credentials', {
      email: formData.get('email'),
      password: formData.get('password'),
      redirectTo: '/dashboard',
    })
  } catch (error) {
    if (error instanceof AuthError) {
      // CredentialsSignin (and any other auth error) → generic message; never
      // reveal whether the email exists vs. the password was wrong.
      return 'Invalid email or password.'
    }
    // Redirects (and anything else) must bubble up.
    throw error
  }
}

/** Email + one-time code from /api/auth/code. */
export async function authenticateWithCode(
  _prevState: string | undefined,
  formData: FormData
): Promise<string | undefined> {
  try {
    await signIn('credentials', {
      email: formData.get('email'),
      code: String(formData.get('code') ?? '').replace(/\D/g, ''),
      redirectTo: '/dashboard',
    })
  } catch (error) {
    if (error instanceof AuthError) {
      return 'That code is wrong or has expired. Request a new one.'
    }
    throw error
  }
}
