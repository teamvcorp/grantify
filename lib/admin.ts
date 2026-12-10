import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { adminAudit } from '@/lib/collections'
import type { AdminAuditAction } from '@/lib/types'

/**
 * Platform-admin gate + audit log. SERVER-ONLY.
 *
 * WHO IS A PLATFORM ADMIN: a user whose record has `platform_admin: true`.
 * This is a different thing from the org `role` ('admin' | 'member' | 'viewer'):
 *   - `role`           = what you may do inside YOUR org (Settings, team, billing)
 *   - `platform_admin` = you operate Grantify itself (/admin, every org)
 * A customer's org admin is NOT a platform admin. The flag is never exposed on
 * any customer-facing form or API — see User.platform_admin in lib/types.ts.
 *
 * TENANCY EXCEPTION: code behind `requirePlatformAdmin()` is the ONLY code in
 * the app allowed to query collections without an `org_id` filter. Every such
 * query should live under app/api/admin/ and nowhere else.
 */

export interface PlatformAdminSession {
  userId: ObjectId
  email: string
}

type Gate = { ok: true; admin: PlatformAdminSession } | { ok: false; res: NextResponse }

/**
 * Resolve the caller as a platform admin or produce the error response to
 * return. 401 when not signed in; 403 when signed in but not a platform admin
 * (the generic message does not reveal that /admin exists).
 */
export async function requirePlatformAdmin(): Promise<Gate> {
  const session = await auth()
  if (!session?.user?.id) {
    return { ok: false, res: NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }) }
  }
  if (session.user.platform_admin !== true || !ObjectId.isValid(session.user.id)) {
    return { ok: false, res: NextResponse.json({ error: 'Not found.' }, { status: 403 }) }
  }
  return {
    ok: true,
    admin: { userId: new ObjectId(session.user.id), email: session.user.email ?? '' },
  }
}

/**
 * Record an admin mutation. Best-effort like lib/activity.ts: a logging hiccup
 * must not fail the action, but it is logged loudly because an audit gap matters.
 */
export async function logAdminAction(
  admin: PlatformAdminSession,
  action: AdminAuditAction,
  detail: string,
  target?: { collection: string; id: string }
): Promise<void> {
  try {
    const col = await adminAudit()
    await col.insertOne({
      actor_id: admin.userId,
      actor_email: admin.email,
      action,
      target,
      detail,
      created_at: new Date(),
    })
  } catch (err) {
    console.error('[admin] audit write failed:', action, detail, err)
  }
}

/** Parse a route param as an ObjectId or produce a 400. */
export function parseId(id: string): { ok: true; id: ObjectId } | { ok: false; res: NextResponse } {
  if (!ObjectId.isValid(id)) {
    return { ok: false, res: NextResponse.json({ error: 'Invalid id.' }, { status: 400 }) }
  }
  return { ok: true, id: new ObjectId(id) }
}
