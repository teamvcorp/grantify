import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { grantLeads } from '@/lib/collections'
import { leadToClient, sortLeads } from '@/lib/leads'

/**
 * GET /api/leads?purpose_id=<id>[&state=new|imported|dismissed]
 * The saved discovery results for one purpose — grants and funders — sorted
 * open → recurring → needs checking, best fit first. ORG-SCOPED.
 */
export const runtime = 'nodejs'

export async function GET(req: Request) {
  const session = await auth()
  if (!session?.user?.org_id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }
  const url = new URL(req.url)
  const purposeId = url.searchParams.get('purpose_id')
  if (!purposeId || !ObjectId.isValid(purposeId)) {
    return NextResponse.json({ error: 'A valid purpose_id is required.' }, { status: 400 })
  }
  const filter: Record<string, unknown> = {
    org_id: new ObjectId(session.user.org_id),
    purpose_id: new ObjectId(purposeId),
  }
  const state = url.searchParams.get('state')
  if (state === 'new' || state === 'imported' || state === 'dismissed') filter.state = state

  const col = await grantLeads()
  const rows = await col.find(filter).limit(500).toArray()
  return NextResponse.json({ leads: sortLeads(rows).map(leadToClient) })
}
