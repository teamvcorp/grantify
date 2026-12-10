import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { grantLeads, purposes } from '@/lib/collections'
import { grantToClient, insertGrant } from '@/lib/grant-import'
import { leadToClient } from '@/lib/leads'
import { GrantInput } from '@/lib/schemas'
import { logActivity } from '@/lib/activity'

/**
 * POST /api/leads/[id]/import — turn a saved lead into a tracked grant.
 *
 * Carries EVERYTHING the verifier found (tier, deadline kind, next cycle,
 * eligibility, fit, source page) into the grant, so nothing is lost between
 * discovery and the workspace. A funder lead (no specific program) becomes a
 * placeholder grant named after the funder; the client then runs "Refresh
 * from source" to read the page and fill in the details — the same flow a
 * verified grant gets, so every imported grant ends up at the same level.
 *
 * Idempotent: importing twice returns the existing grant.
 */
export const runtime = 'nodejs'

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await auth()
  if (!session?.user?.org_id) {
    return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 })
  }
  if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Invalid id.' }, { status: 400 })
  const orgId = new ObjectId(session.user.org_id)

  const leadsCol = await grantLeads()
  const lead = await leadsCol.findOne({ _id: new ObjectId(id), org_id: orgId })
  if (!lead) return NextResponse.json({ error: 'Lead not found.' }, { status: 404 })

  if (lead.state === 'imported' && lead.grant_id) {
    return NextResponse.json({ lead: leadToClient(lead), grant_id: lead.grant_id.toString(), duplicate: true })
  }

  // The lead's purpose must still exist and belong to this org.
  const purpose = await (await purposes()).findOne({ _id: lead.purpose_id, org_id: orgId })
  if (!purpose) return NextResponse.json({ error: 'Purpose not found.' }, { status: 404 })

  const isGrant = lead.kind === 'grant'
  // Build the import through the SAME validator POST /api/grants uses.
  const input = GrantInput.safeParse({
    purpose_id: lead.purpose_id.toString(),
    name: isGrant ? lead.name : `${lead.funder} — grant program`,
    funder: lead.funder,
    funder_type: lead.funder_type,
    amount_min: lead.amount_min ?? 0,
    amount_max: lead.amount_max ?? 0,
    deadline_full: lead.deadline_kind === 'fixed' ? lead.deadline : null,
    url: lead.url,
    focus_areas: lead.focus_areas,
    notes: isGrant ? '' : [lead.focus, lead.cycle ? `Cycle: ${lead.cycle}` : ''].filter(Boolean).join('\n'),
    discovered_by: 'ai',
    deadline_kind: lead.deadline_kind,
    next_cycle: lead.next_cycle,
    discovery_status: lead.tier,
    source_url: lead.source_url,
    eligibility: lead.eligibility,
    fit_score: lead.fit_score,
    fit_reasons: lead.fit_reasons,
  })
  if (!input.success) {
    return NextResponse.json({ error: 'This lead is missing details needed to import it.' }, { status: 422 })
  }

  const grant = await insertGrant(orgId, lead.purpose_id, input.data, {
    lead_id: lead._id,
    summary: isGrant ? lead.summary : lead.focus,
  })

  const updated = await leadsCol.findOneAndUpdate(
    { _id: lead._id, org_id: orgId },
    { $set: { state: 'imported', grant_id: grant._id!, updated_at: new Date() } },
    { returnDocument: 'after' }
  )

  await logActivity({
    grant_id: grant._id!,
    org_id: orgId,
    user_id: new ObjectId(session.user.id),
    type: 'note_added',
    detail: isGrant
      ? `Imported from AI discovery (${lead.tier ?? 'unconfirmed'}${lead.fit_score != null ? `, fit ${lead.fit_score}/100` : ''}).`
      : 'Added from the funder directory — run "Refresh from source" to read their page.',
  }).catch(() => {})

  return NextResponse.json(
    { grant: grantToClient(grant), lead: updated ? leadToClient(updated) : leadToClient(lead), needs_refresh: !isGrant },
    { status: 201 }
  )
}
