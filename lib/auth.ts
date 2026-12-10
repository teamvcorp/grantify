import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import Google from 'next-auth/providers/google'
import { z } from 'zod'
import { ObjectId } from 'mongodb'
import type { Provider } from 'next-auth/providers'
import { users } from './collections'
import { verifyPassword } from './password'
import { consumeCode } from './login-code'
import { checkRateLimit, getClientIp, peekRateLimit, resetRateLimit } from './rate-limit'

/**
 * Credential brute-force throttling.
 *
 * Enforced inside `authorize` on purpose: the login server action is NOT the
 * only way in — anything can POST straight to /api/auth/callback/credentials,
 * so a limit in the action alone would be trivially bypassed.
 *
 * Only FAILURES are counted, and a success clears the counter. Counting every
 * attempt would throttle a shared office IP for signing in normally.
 *
 * The per-account key deliberately includes the IP. Keying on the email alone
 * would let anyone lock a known user out of their own account by spamming bad
 * passwords — turning a defence into a denial-of-service against your customer.
 */
const LOGIN_WINDOW_SECONDS = 15 * 60
/** Per source IP across all accounts — catches spraying many emails. */
const LOGIN_FAILS_PER_IP = 20
/** Per account from one IP — generous, so real typos don't lock anyone out. */
const LOGIN_FAILS_PER_ACCOUNT = 10

/** How often a live session is re-checked against the users collection. */
const REVALIDATE_MS = 60 * 1000

/** Emails listed in PLATFORM_ADMIN_EMAILS (comma-separated) — see bootstrap note in authorize(). */
function isBootstrapPlatformAdmin(email: string): boolean {
  const raw = process.env.PLATFORM_ADMIN_EMAILS
  if (!raw) return false
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email)
}

/**
 * NextAuth v5 (Auth.js) configuration — the single source of auth truth.
 *
 * BUILD-SAFE: `NextAuth(...)` does not connect to the DB or read secrets at import
 * time (AUTH_SECRET is only required when a request is actually handled), so this
 * module is safe to import during `next build` before env vars exist. The DB is
 * touched only inside `authorize`, which runs on credential sign-in.
 *
 * SESSIONS: JWT strategy (no DB session table). We mint `id`, `org_id`, and `role`
 * into the token on sign-in and surface them on `session.user` — every org-scoped
 * query downstream filters by `session.user.org_id` (see NOTES.md multi-tenancy rule).
 *
 * SERVER-ONLY: never import this into a client component.
 */

/**
 * Two ways to prove it's you: a password, or a one-time emailed code
 * (lib/login-code.ts). Exactly one must be present. The code path shares the
 * same throttling and the same generic failure as the password path.
 */
const credentialsSchema = z
  .object({
    email: z.email().trim().toLowerCase(),
    password: z.string().min(1).optional(),
    code: z.string().trim().min(6).max(7).optional(),
  })
  .refine((v) => Boolean(v.password) !== Boolean(v.code), {
    message: 'Provide a password or a code, not both.',
  })

// Google is optional — only wire it when both halves of the credential are set,
// otherwise NextAuth would render a broken provider button.
const googleEnabled = Boolean(
  process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET
)

const providers: Provider[] = [
  Credentials({
    credentials: {
      email: { label: 'Email', type: 'email' },
      password: { label: 'Password', type: 'password' },
      code: { label: 'Code', type: 'text' },
    },
    authorize: async (raw) => {
      // Returning null => NextAuth surfaces a generic CredentialsSignin error.
      // We never reveal whether the email exists vs. the password was wrong.
      // Auth.js passes every declared field, so an unused one arrives as ''
      // or undefined — normalise blanks away before validating.
      const input = raw as Record<string, unknown>
      const parsed = credentialsSchema.safeParse({
        email: input.email,
        password: typeof input.password === 'string' && input.password ? input.password : undefined,
        code: typeof input.code === 'string' && input.code ? input.code : undefined,
      })
      if (!parsed.success) return null
      const { email, password, code } = parsed.data

      // Throttle BEFORE touching the database or hashing, so a flood costs us
      // as little as possible.
      const ip = await getClientIp()
      const ipKey = `login:fail:ip:${ip}`
      const acctKey = `login:fail:acct:${email}:${ip}`
      // When the IP can't be determined every caller collapses into one bucket,
      // so an IP-wide limit would throttle unrelated real users. Fall back to
      // the per-account limit only rather than punishing everyone together.
      const haveIp = ip !== 'unknown'
      const [ipOk, acctOk] = await Promise.all([
        haveIp
          ? peekRateLimit(ipKey, LOGIN_FAILS_PER_IP, LOGIN_WINDOW_SECONDS)
          : Promise.resolve({ allowed: true, remaining: 0, retryAfterSeconds: 0 }),
        peekRateLimit(acctKey, LOGIN_FAILS_PER_ACCOUNT, LOGIN_WINDOW_SECONDS),
      ])
      if (!ipOk.allowed || !acctOk.allowed) {
        console.warn(`[auth] login throttled for ${ip}`)
        // Same generic failure as a bad password — never confirm that an
        // account exists or that a lockout is in effect.
        return null
      }

      /** Count this failure, then fail. */
      const fail = async () => {
        await Promise.all([
          haveIp
            ? checkRateLimit(ipKey, LOGIN_FAILS_PER_IP, LOGIN_WINDOW_SECONDS)
            : Promise.resolve(null),
          checkRateLimit(acctKey, LOGIN_FAILS_PER_ACCOUNT, LOGIN_WINDOW_SECONDS),
        ])
        return null
      }

      const col = await users()
      const user = await col.findOne({ email })
      if (!user) return await fail()

      if (code) {
        // One-time emailed code. The code's own attempt counter (5) is the
        // main guard; the login throttle above still applies on top.
        const ok = await consumeCode(email, 'login', code)
        if (!ok) return await fail()
      } else {
        if (!user.password_hash || !password) return await fail()
        const ok = await verifyPassword(password, user.password_hash)
        if (!ok) return await fail()
      }

      // Clear the account counter so earlier typos don't leave this user one
      // attempt away from a lockout for the rest of the window.
      await resetRateLimit(acctKey, LOGIN_WINDOW_SECONDS)

      // Best-effort last_login stamp; don't fail the login if this write hiccups.
      await col
        .updateOne({ _id: user._id }, { $set: { last_login: new Date() } })
        .catch(() => {})

      // PLATFORM ADMIN BOOTSTRAP. The flag normally comes only from the DB
      // (scripts/grant-platform-admin.ts or the admin Users page). To create
      // the FIRST platform admin without database access, the deployment may
      // list emails in PLATFORM_ADMIN_EMAILS; a listed account is promoted
      // once, here, after its password has been verified. This only ever
      // GRANTS (never revokes), so removing an email from the env later does
      // not demote anyone — use the script or the admin page for that.
      let platformAdmin = user.platform_admin === true
      if (!platformAdmin && isBootstrapPlatformAdmin(email)) {
        await col
          .updateOne({ _id: user._id }, { $set: { platform_admin: true } })
          .then(() => {
            platformAdmin = true
            console.warn(`[auth] bootstrapped platform admin: ${email}`)
          })
          .catch((err) => console.error('[auth] platform admin bootstrap failed:', err))
      }

      return {
        id: user._id!.toString(),
        email: user.email,
        name: user.name,
        org_id: user.org_id.toString(),
        role: user.role,
        platform_admin: platformAdmin,
      }
    },
  }),
  ...(googleEnabled ? [Google] : []),
]

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: 'jwt' },
  pages: { signIn: '/login' },
  providers,
  callbacks: {
    // Persist tenant + role onto the JWT at sign-in, then RE-VALIDATE it.
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id
        token.org_id = (user as { org_id?: string }).org_id
        token.role = (user as { role?: string }).role
        // Platform operator flag — distinct from org `role`. Re-read below on
        // the same cadence so a revoke lands within REVALIDATE_MS.
        token.platform_admin = (user as { platform_admin?: boolean }).platform_admin === true
        token.checked_at = Date.now()
        return token
      }

      // SECURITY: a JWT is self-contained, so without this check a member an
      // admin removed (or demoted) kept their old access until the token
      // expired — up to 30 days. Re-read the user at most once per
      // REVALIDATE_MS: a removed user is signed out, a changed role or org
      // takes effect. One indexed _id lookup per minute per user is cheap.
      // Narrow explicitly: this next-auth beta types token fields loosely.
      const userId = typeof token.id === 'string' ? token.id : null
      const checkedAt = typeof token.checked_at === 'number' ? token.checked_at : 0
      if (userId && ObjectId.isValid(userId)) {
        const due = Date.now() - checkedAt > REVALIDATE_MS
        if (due) {
          try {
            const current = await (await users()).findOne(
              { _id: new ObjectId(userId) },
              { projection: { org_id: 1, role: 1, platform_admin: 1 } }
            )
            // Returning null ends the session (Auth.js clears the cookie).
            if (!current) return null
            token.org_id = current.org_id.toString()
            token.role = current.role
            token.platform_admin = current.platform_admin === true
            token.checked_at = Date.now()
          } catch (err) {
            // Fail OPEN on a database blip, matching lib/rate-limit.ts: logging
            // every user out because Mongo hiccuped would be a self-made outage.
            // The check simply runs again on the next request.
            console.warn('[auth] session revalidation skipped:', err)
          }
        }
      }
      return token
    },
    // Expose the same fields on the session consumed by server components / DAL.
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string
        session.user.org_id = token.org_id as string
        session.user.role = token.role as string
        session.user.platform_admin = token.platform_admin === true
      }
      return session
    },
  },
})
