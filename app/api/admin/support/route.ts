import { NextResponse } from 'next/server'
import { supportThreads } from '@/lib/collections'
import { requirePlatformAdmin } from '@/lib/admin'
import { threadToClient } from '@/lib/support'
import type { SupportThread } from '@/lib/types'

/**
 * GET /api/admin/support?status=open|answered|closed|all — the inbox.
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin().
 */
export const runtime = 'nodejs'

interface Row extends SupportThread {
  org_name: string
  user_email: string
  user_name: string
}

export async function GET(req: Request) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res

  const status = new URL(req.url).searchParams.get('status') ?? 'active'
  const match =
    status === 'all'
      ? {}
      : status === 'active'
        ? { status: { $ne: 'closed' } }
        : ['open', 'answered', 'closed'].includes(status)
          ? { status }
          : {}

  const rows = await (await supportThreads())
    .aggregate<Row>([
      { $match: match },
      { $sort: { last_message_at: -1 } },
      { $limit: 300 },
      { $lookup: { from: 'orgs', localField: 'org_id', foreignField: '_id', as: 'org' } },
      { $lookup: { from: 'users', localField: 'user_id', foreignField: '_id', as: 'user' } },
      {
        $addFields: {
          org_name: { $ifNull: [{ $arrayElemAt: ['$org.name', 0] }, '(missing org)'] },
          user_email: { $ifNull: [{ $arrayElemAt: ['$user.email', 0] }, ''] },
          user_name: { $ifNull: [{ $arrayElemAt: ['$user.name', 0] }, ''] },
        },
      },
      { $project: { org: 0, user: 0 } },
    ])
    .toArray()

  return NextResponse.json({
    threads: rows.map((t) => ({
      ...threadToClient(t),
      org_name: t.org_name,
      user_email: t.user_email,
      user_name: t.user_name,
    })),
  })
}
