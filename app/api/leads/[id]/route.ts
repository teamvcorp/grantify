import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { grantLeads } from '@/lib/collections'
import { leadToClient } from '@/lib/leads'
import { LeadPatch } from '@/lib/schemas'

/**
 * PATCH  /api/leads/[id]  { state: 'dismissed' | 'new' } — hide or restore a lead.
 * DELETE /api/leads/[id]  — remove it entirely (discovery may re-find it later).
 * Both load with {_id, org_id}: a guessed id from another org 404s identically.
 */
export const runtime = 'nodejs'

async function scoped(id: string) {
  const session = await auth()
  if (!session?.user?.org_id) return { error: 'Not authenticated.', status: 401 as const }
  if (!ObjectId.isValid(id)) return { error: 'Invalid id.', status: 400 as const }
  return { filter: { _id: new ObjectId(id), org_id: new ObjectId(session.user.org_id) } }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const s = await scoped(id)
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = LeadPatch.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid update.' }, { status: 400 })

  const col = await grantLeads()
  // An imported lead keeps its link to the grant; it can't be flipped back to 'new'.
  const updated = await col.findOneAndUpdate(
    { ...s.filter, state: { $ne: 'imported' } },
    { $set: { state: parsed.data.state, updated_at: new Date() } },
    { returnDocument: 'after' }
  )
  if (!updated) return NextResponse.json({ error: 'Lead not found.' }, { status: 404 })
  return NextResponse.json({ lead: leadToClient(updated) })
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const s = await scoped(id)
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })
  const col = await grantLeads()
  const res = await col.deleteOne(s.filter)
  if (res.deletedCount === 0) return NextResponse.json({ error: 'Lead not found.' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
