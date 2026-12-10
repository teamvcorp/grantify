import { NextResponse } from 'next/server'
import { users } from '@/lib/collections'
import { logAdminAction, parseId, requirePlatformAdmin } from '@/lib/admin'
import { AdminUserPatch } from '@/lib/schemas'

/**
 * PATCH /api/admin/users/[id] — set platform_admin and/or org role (audited).
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin().
 *
 * Guardrails:
 *  - You cannot revoke your OWN platform_admin here (so the last operator can't
 *    lock everyone out by accident; use the script if you really mean it).
 *  - Changing `role` here is the same org-level role Settings manages; it is
 *    offered so an operator can rescue an org whose only admin left.
 */
export const runtime = 'nodejs'

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res
  const p = parseId((await params).id)
  if (!p.ok) return p.res

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = AdminUserPatch.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' }, { status: 400 })
  }

  const col = await users()
  const user = await col.findOne({ _id: p.id }, { projection: { email: 1, role: 1, platform_admin: 1 } })
  if (!user) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const target = { collection: 'users', id: p.id.toString() }
  const { platform_admin, role } = parsed.data

  if (platform_admin !== undefined && platform_admin !== (user.platform_admin === true)) {
    if (!platform_admin && p.id.equals(gate.admin.userId)) {
      return NextResponse.json({ error: 'You cannot remove your own platform admin access here.' }, { status: 400 })
    }
    await col.updateOne(
      { _id: p.id },
      platform_admin ? { $set: { platform_admin: true } } : { $unset: { platform_admin: '' } }
    )
    await logAdminAction(
      gate.admin,
      'user.platform_admin_set',
      `${user.email}: platform_admin ${user.platform_admin === true} → ${platform_admin}`,
      target
    )
  }
  if (role !== undefined && role !== user.role) {
    await col.updateOne({ _id: p.id }, { $set: { role } })
    await logAdminAction(gate.admin, 'user.role_set', `${user.email}: role ${user.role} → ${role}`, target)
  }

  const after = await col.findOne({ _id: p.id }, { projection: { role: 1, platform_admin: 1 } })
  return NextResponse.json({ role: after?.role ?? user.role, platform_admin: after?.platform_admin === true })
}
