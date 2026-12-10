import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { grants, purposes } from '@/lib/collections'
import { GrantInput, GRANT_STATUSES } from '@/lib/schemas'
import { grantToClient as toClient, insertGrant } from '@/lib/grant-import'

/**
 * /api/grants — list (GET) and import/create (POST) the org's grants.
 * Federal (Grants.gov) results and manual entries flow through POST here;
 * saved discovery leads import via POST /api/leads/[id]/import. All three end
 * in `insertGrant` (lib/grant-import.ts) so the stored shape is identical.
 * Multi-tenancy: org_id from the session on every query — see NOTES.md.
 */
export const runtime = 'nodejs'

export async function GET(req: Request) {
  const session = await auth()
  if (!session?.user?.org_id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }

  const url = new URL(req.url)
  const filter: Record<string, unknown> = { org_id: new ObjectId(session.user.org_id) }

  const purposeId = url.searchParams.get('purpose_id')
  if (purposeId && ObjectId.isValid(purposeId)) {
    filter.purpose_id = new ObjectId(purposeId)
  }
  const status = url.searchParams.get('status')
  if (status && (GRANT_STATUSES as readonly string[]).includes(status)) {
    filter.status = status
  }

  const col = await grants()
  const docs = await col.find(filter).sort({ updated_at: -1 }).toArray()
  return NextResponse.json({ grants: docs.map(toClient) })
}

export async function POST(req: Request) {
  const session = await auth()
  if (!session?.user?.org_id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = GrantInput.safeParse(body)
  if (!parsed.success || !ObjectId.isValid(parsed.data.purpose_id)) {
    return NextResponse.json(
      { error: 'Invalid grant.', details: parsed.success ? undefined : parsed.error.flatten() },
      { status: 400 }
    )
  }

  const orgId = new ObjectId(session.user.org_id)
  const purposeId = new ObjectId(parsed.data.purpose_id)

  // The target purpose must belong to this org.
  const purposesCol = await purposes()
  const purpose = await purposesCol.findOne({ _id: purposeId, org_id: orgId })
  if (!purpose) {
    return NextResponse.json({ error: 'Purpose not found.' }, { status: 404 })
  }

  // Skip duplicate federal imports (same org + Grants.gov id).
  const col = await grants()
  if (parsed.data.grantsgov_id) {
    const existing = await col.findOne({
      org_id: orgId,
      grantsgov_id: parsed.data.grantsgov_id,
    })
    if (existing) {
      return NextResponse.json(
        { grant: toClient(existing), duplicate: true },
        { status: 200 }
      )
    }
  }

  const created = await insertGrant(orgId, purposeId, parsed.data)
  return NextResponse.json({ grant: toClient(created) }, { status: 201 })
}
