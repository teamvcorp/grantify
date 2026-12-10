import { NextResponse } from 'next/server'
import { orgs } from '@/lib/collections'
import { requirePlatformAdmin } from '@/lib/admin'
import type { Org } from '@/lib/types'

/**
 * GET /api/admin/orgs?q=<search> — every organization with member/grant counts.
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin().
 */
export const runtime = 'nodejs'

interface OrgRow extends Org {
  member_count: number
  grant_count: number
}

export async function GET(req: Request) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res

  const q = new URL(req.url).searchParams.get('q')?.trim().slice(0, 100) ?? ''
  // Escape the user-typed search so it is a literal match, not a regex.
  const match = q ? { name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {}

  const rows = await (await orgs())
    .aggregate<OrgRow>([
      { $match: match },
      { $sort: { created_at: -1 } },
      { $limit: 500 },
      { $lookup: { from: 'users', localField: '_id', foreignField: 'org_id', as: 'members' } },
      { $lookup: { from: 'grants', localField: '_id', foreignField: 'org_id', as: 'grantDocs' } },
      {
        $addFields: { member_count: { $size: '$members' }, grant_count: { $size: '$grantDocs' } },
      },
      { $project: { members: 0, grantDocs: 0, logo_url: 0, ai_instructions: 0 } },
    ])
    .toArray()

  return NextResponse.json({
    orgs: rows.map((o) => ({
      id: o._id!.toString(),
      name: o.name,
      ein: o.ein,
      plan: o.plan,
      ai_credits_cents: o.ai_credits_cents ?? null,
      ai_spent_cents: o.ai_spent_cents ?? 0,
      member_count: o.member_count,
      grant_count: o.grant_count,
      stripe_customer_id: o.stripe_customer_id,
      created_at: o.created_at.toISOString(),
    })),
  })
}
