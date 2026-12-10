import { ObjectId } from 'mongodb'
import { grantLeads } from './collections'
import { normalizeUrl } from './discovery'
import type { FunderLead, QualifiedGrant } from './discovery'
import type { GrantLead } from './types'

/**
 * Discovery LEADS — the saved "list of potential grants" the user decides on.
 *
 * WHY: discovery results used to live only in the browser. A reload lost every
 * verified grant and the whole funder directory, and the only way to keep one
 * was to import it into the pipeline immediately. Leads persist per purpose,
 * accumulate across runs (upsert on url), and carry their tier + fit score so
 * the user can sort, dismiss, re-check or import at their own pace.
 *
 * Every function here takes org_id explicitly and filters by it. A lead id on
 * its own is never enough to read or change a lead (multi-tenancy rule).
 */

/** Sort order for tiers: open first, then recurring, then needs-checking. */
const TIER_RANK: Record<string, number> = { open: 0, recurring: 1, unconfirmed: 2 }

export function leadToClient(l: GrantLead) {
  return {
    id: l._id!.toString(),
    purpose_id: l.purpose_id.toString(),
    kind: l.kind,
    name: l.name,
    funder: l.funder,
    funder_type: l.funder_type,
    url: l.url,
    source_url: l.source_url,
    amount_min: l.amount_min,
    amount_max: l.amount_max,
    deadline_kind: l.deadline_kind,
    deadline: l.deadline,
    next_cycle: l.next_cycle,
    eligibility: l.eligibility,
    focus_areas: l.focus_areas,
    summary: l.summary,
    focus: l.focus,
    cycle: l.cycle,
    tier: l.tier,
    tier_note: l.tier_note,
    fit_score: l.fit_score,
    fit_reasons: l.fit_reasons,
    concerns: l.concerns,
    state: l.state,
    grant_id: l.grant_id ? l.grant_id.toString() : null,
    found_at: l.found_at.toISOString(),
    verified_at: l.verified_at ? l.verified_at.toISOString() : null,
  }
}
export type LeadClient = ReturnType<typeof leadToClient>

/** Open before recurring before unconfirmed; within a tier, best fit first; funders last. */
export function sortLeads(leads: GrantLead[]): GrantLead[] {
  return [...leads].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'grant' ? -1 : 1
    const ta = a.tier ? TIER_RANK[a.tier] ?? 3 : 3
    const tb = b.tier ? TIER_RANK[b.tier] ?? 3 : 3
    if (ta !== tb) return ta - tb
    const fa = a.fit_score ?? -1
    const fb = b.fit_score ?? -1
    if (fa !== fb) return fb - fa
    return b.found_at.getTime() - a.found_at.getTime()
  })
}

/** The empty shape every lead starts from, so both kinds have every field. */
function blankLead(orgId: ObjectId, purposeId: ObjectId, url: string, now: Date) {
  return {
    org_id: orgId,
    purpose_id: purposeId,
    url_key: normalizeUrl(url),
    url,
    source_url: '',
    amount_min: null as number | null,
    amount_max: null as number | null,
    deadline_kind: 'unknown' as const,
    deadline: null as string | null,
    next_cycle: null as string | null,
    eligibility: '',
    focus_areas: [] as string[],
    summary: '',
    focus: '',
    cycle: '',
    tier: null as GrantLead['tier'],
    tier_note: '',
    fit_score: null as number | null,
    fit_reasons: [] as string[],
    concerns: [] as string[],
    found_at: now,
    verified_at: null as Date | null,
  }
}

/**
 * Save or refresh a VERIFIED grant as a lead. Upserts on (org, purpose, url):
 * a re-check refreshes the facts in place. State is preserved — a dismissed or
 * imported lead stays that way; only a brand-new one starts as 'new'.
 */
export async function upsertGrantLead(
  orgId: ObjectId,
  purposeId: ObjectId,
  g: QualifiedGrant & { source_url?: string }
): Promise<GrantLead> {
  const col = await grantLeads()
  const now = new Date()
  const base = blankLead(orgId, purposeId, g.url, now)
  const res = await col.findOneAndUpdate(
    { org_id: orgId, purpose_id: purposeId, url_key: base.url_key },
    {
      $set: {
        kind: 'grant',
        name: g.name,
        funder: g.funder,
        funder_type: g.funder_type,
        url: g.url,
        source_url: g.source_url ?? '',
        amount_min: g.amount_min,
        amount_max: g.amount_max,
        deadline_kind: g.deadline_kind,
        deadline: g.deadline,
        next_cycle: g.next_cycle,
        eligibility: g.eligibility,
        focus_areas: g.focus_areas,
        summary: g.summary,
        tier: g.status,
        tier_note: g.status_note,
        fit_score: g.fit_score,
        fit_reasons: g.fit_reasons,
        concerns: g.concerns,
        updated_at: now,
        verified_at: now,
      },
      $setOnInsert: {
        org_id: orgId,
        purpose_id: purposeId,
        url_key: base.url_key,
        focus: '',
        cycle: '',
        state: 'new',
        grant_id: null,
        found_at: now,
      },
    },
    { upsert: true, returnDocument: 'after' }
  )
  return res!
}

/**
 * Save a FUNDER lead (no specific opportunity). Never downgrades a grant lead
 * at the same URL, and never touches state. `note` lets the verifier record
 * why a candidate was demoted (page refused to load, etc.).
 */
export async function upsertFunderLead(
  orgId: ObjectId,
  purposeId: ObjectId,
  f: FunderLead & { name?: string; note?: string }
): Promise<GrantLead | null> {
  const col = await grantLeads()
  const now = new Date()
  const base = blankLead(orgId, purposeId, f.url, now)
  const existing = await col.findOne({ org_id: orgId, purpose_id: purposeId, url_key: base.url_key })
  if (existing?.kind === 'grant') return existing
  const res = await col.findOneAndUpdate(
    { org_id: orgId, purpose_id: purposeId, url_key: base.url_key },
    {
      $set: {
        kind: 'funder',
        name: f.name ?? f.funder,
        funder: f.funder,
        funder_type: f.funder_type,
        url: f.url,
        focus: f.focus,
        cycle: f.cycle,
        tier_note: f.note ?? '',
        updated_at: now,
      },
      $setOnInsert: { ...base, state: 'new', grant_id: null },
    },
    { upsert: true, returnDocument: 'after' }
  )
  return res
}

/** URL keys of leads that are live (new or imported) for a purpose — phase 1 skips these. */
export async function loadLeadKeys(orgId: ObjectId, purposeId: ObjectId): Promise<Set<string>> {
  const col = await grantLeads()
  const rows = await col
    .find({ org_id: orgId, purpose_id: purposeId, state: { $ne: 'dismissed' } })
    .project<{ url_key: string }>({ url_key: 1 })
    .toArray()
  return new Set(rows.map((r) => r.url_key))
}
