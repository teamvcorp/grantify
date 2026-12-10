import { ObjectId } from 'mongodb'
import { grants } from './collections'
import type { GrantInput } from './schemas'
import type { Grant, GrantPhase } from './types'

/**
 * The ONE way a grant enters the pipeline. Used by:
 *   POST /api/grants             — federal results, manual entry
 *   POST /api/leads/[id]/import  — a saved discovery lead
 * Keeping it here means both paths store the same shape, so the workspace,
 * form builder and narrative tools behave identically whatever the source.
 *
 * `requirements_raw` is what every AI route reads as "what the funder funds".
 * When the caller gives no explicit requirements, it is composed from the
 * discovery facts (eligibility, summary, focus areas) rather than left blank,
 * so an AI-discovered grant reaches the form builder with real content.
 */
export function composeRequirements(input: {
  requirements_raw?: string
  eligibility?: string
  summary?: string
  focus_areas?: string[]
  next_cycle?: string | null
}): string {
  if (input.requirements_raw?.trim()) return input.requirements_raw.trim()
  const parts: string[] = []
  if (input.eligibility?.trim()) parts.push(`Eligibility: ${input.eligibility.trim()}`)
  if (input.summary?.trim()) parts.push(input.summary.trim())
  if (input.focus_areas?.length) parts.push(`Focus areas: ${input.focus_areas.join(', ')}`)
  if (input.next_cycle?.trim()) parts.push(`Next cycle: ${input.next_cycle.trim()}`)
  return parts.join('\n\n')
}

export function grantToClient(g: Grant) {
  return {
    id: g._id!.toString(),
    purpose_id: g.purpose_id.toString(),
    name: g.name,
    funder: g.funder,
    funder_type: g.funder_type,
    amount_min: g.amount_min,
    amount_max: g.amount_max,
    status: g.status,
    phase: g.phase,
    deadline_full: g.deadline_full ? g.deadline_full.toISOString() : null,
    url: g.url,
    focus_areas: g.focus_areas,
    notes: g.notes,
    discovered_by: g.discovered_by,
    grantsgov_id: g.grantsgov_id ?? null,
    deadline_kind: g.deadline_kind ?? (g.deadline_full ? 'fixed' : 'unknown'),
    next_cycle: g.next_cycle ?? null,
    discovery_status: g.discovery_status ?? null,
    fit_score: g.fit_score ?? null,
  }
}

/**
 * Insert a grant for `orgId` under `purposeId`. The caller has ALREADY checked
 * that the purpose belongs to the org (this function trusts its arguments).
 */
export async function insertGrant(
  orgId: ObjectId,
  purposeId: ObjectId,
  input: GrantInput,
  extra: { lead_id?: ObjectId | null; summary?: string } = {}
): Promise<Grant> {
  const col = await grants()
  const now = new Date()
  const { deadline_full, purpose_id: _pid, phase, requirements_raw, ...rest } = input
  void _pid
  const doc: Grant = {
    ...rest,
    requirements_raw: composeRequirements({
      requirements_raw,
      eligibility: input.eligibility,
      summary: extra.summary,
      focus_areas: input.focus_areas,
      next_cycle: input.next_cycle,
    }),
    phase: phase as GrantPhase,
    org_id: orgId,
    purpose_id: purposeId,
    deadline_loi: null,
    // Only a FIXED date is a deadline; rolling/annual/unknown stay open.
    deadline_full: deadline_full && input.deadline_kind !== 'rolling' ? new Date(deadline_full) : null,
    deadline_report: null,
    lead_id: extra.lead_id ?? null,
    created_at: now,
    updated_at: now,
  }
  const res = await col.insertOne(doc)
  return { ...doc, _id: res.insertedId }
}
