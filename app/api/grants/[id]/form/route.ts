import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { auth } from '@/lib/auth'
import { grantForms } from '@/lib/collections'
import { FormPatch } from '@/lib/schemas'
import { formToClient } from '@/lib/forms'
import { updateFieldAnswers } from '@/lib/form-store'

/**
 * /api/grants/[id]/form — read (GET) and save manual edits (PATCH) to the
 * AI-generated GrantForm for a grant. Generation/matching live under /api/ai/*.
 */
export const runtime = 'nodejs'

async function scopeFor(id: string) {
  const session = await auth()
  if (!session?.user?.org_id) return { error: 'Not authenticated.', status: 401 as const }
  if (!ObjectId.isValid(id)) return { error: 'Invalid id.', status: 400 as const }
  return {
    filter: {
      grant_id: new ObjectId(id),
      org_id: new ObjectId(session.user.org_id),
    },
  }
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const scope = await scopeFor(id)
  if ('error' in scope) {
    return NextResponse.json({ error: scope.error }, { status: scope.status })
  }
  const col = await grantForms()
  const form = await col.findOne(scope.filter)
  return NextResponse.json({ form: form ? formToClient(form) : null })
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const scope = await scopeFor(id)
  if ('error' in scope) {
    return NextResponse.json({ error: scope.error }, { status: scope.status })
  }
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = FormPatch.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid update.', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const col = await grantForms()
  const exists = await col.countDocuments(scope.filter, { limit: 1 })
  if (!exists) {
    return NextResponse.json({ error: 'No form for this grant yet.' }, { status: 404 })
  }

  // Write ONLY what the client sent. This used to rewrite the whole form
  // (every field + narrative + LOI) from a read taken moments earlier, so an
  // autosave of one field could undo a KB match, a polish or a teammate's edit
  // that landed in between. Field answers go through the per-field atomic
  // writer; the two drafts are plain top-level $sets.
  const drafts: Record<string, unknown> = {}
  if (parsed.data.narrative_draft !== undefined) drafts.narrative_draft = parsed.data.narrative_draft
  if (parsed.data.loi_draft !== undefined) drafts.loi_draft = parsed.data.loi_draft
  if (Object.keys(drafts).length > 0) {
    await col.updateOne(scope.filter, { $set: { ...drafts, last_updated: new Date() } })
  }

  let completed_pct: number | undefined
  if (parsed.data.answers?.length) {
    const updated = await updateFieldAnswers(
      scope.filter.grant_id,
      scope.filter.org_id,
      parsed.data.answers.map((a) => ({ id: a.id, answer: a.answer, source: 'team' as const }))
    )
    completed_pct = updated?.completed_pct
  }
  // completed_pct lets the client update the progress bar without a reload
  // (a reload would overwrite whatever the user is typing in another field).
  return NextResponse.json({ ok: true, completed_pct })
}
