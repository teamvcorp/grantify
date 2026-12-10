import { NextResponse } from 'next/server'
import { users } from '@/lib/collections'
import { requirePlatformAdmin } from '@/lib/admin'
import type { User } from '@/lib/types'

/**
 * GET /api/admin/users?q=<search> — every user with their org name.
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin(). Never returns password hashes.
 */
export const runtime = 'nodejs'

interface Row extends User {
  org_name: string
}

export async function GET(req: Request) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res

  const q = new URL(req.url).searchParams.get('q')?.trim().slice(0, 100) ?? ''
  const safe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = q
    ? { $or: [{ email: { $regex: safe, $options: 'i' } }, { name: { $regex: safe, $options: 'i' } }] }
    : {}

  const rows = await (await users())
    .aggregate<Row>([
      { $match: match },
      { $sort: { created_at: -1 } },
      { $limit: 500 },
      { $lookup: { from: 'orgs', localField: 'org_id', foreignField: '_id', as: 'org' } },
      { $addFields: { org_name: { $ifNull: [{ $arrayElemAt: ['$org.name', 0] }, '(missing org)'] } } },
      { $project: { org: 0, password_hash: 0, avatar_url: 0 } },
    ])
    .toArray()

  return NextResponse.json({
    users: rows.map((u) => ({
      id: u._id!.toString(),
      email: u.email,
      name: u.name,
      role: u.role,
      platform_admin: u.platform_admin === true,
      org_id: u.org_id.toString(),
      org_name: u.org_name,
      last_login: u.last_login?.toISOString() ?? null,
      created_at: u.created_at.toISOString(),
      welcome_email_sent_at: u.welcome_email_sent_at?.toISOString() ?? null,
    })),
  })
}
