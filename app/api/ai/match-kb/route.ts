import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import {
  getAnthropic,
  requestBaseFor,
  textFromMessage,
  parseJsonFromText,
} from '@/lib/anthropic'
import { grantForms, grants, knowledgeBase, purposes } from '@/lib/collections'
import { formToClient } from '@/lib/forms'
import { updateFieldAnswers, type FieldAnswerUpdate } from '@/lib/form-store'
import { hasCredits, chargeUsage } from '@/lib/credits'
import { getScopedKb, PLAIN_TEXT_RULE, type KbScope } from '@/lib/org-ai'

/**
 * POST /api/ai/match-kb
 * For each field of a grant's form, ask Claude to pick the best Knowledge Base
 * entry (semantic match — no vector infra yet, see NOTES.md) and draft an answer
 * from it. Matched fields become `source: "kb"` with the KB id recorded.
 *
 * PURPOSE-ALIGNED (2026-11-01). This used to send the whole KB with no idea
 * which project the grant was for, so answers learned from one Purpose (say,
 * youth STEM) were pasted into an application for another (say, housing).
 * Now the model sees this grant, its funder's priorities and its Purpose, and
 * every KB entry is labelled THIS PROJECT / ORG-WIDE / OTHER PROJECT. Other
 * projects' entries may supply org-level facts only.
 *
 * It also no longer OVERWRITES answers the team wrote ('team' source): those
 * fields are not even sent to the model. Re-running the match refreshes only
 * empty and previously machine-filled fields.
 */
export const runtime = 'nodejs'
export const maxDuration = 60

const BodySchema = z.object({ grant_id: z.string().min(1) })

const Match = z.object({
  field_id: z.string(),
  kb_id: z.string().nullable(),
  answer: z.string(),
})
const Matches = z.array(Match)

const SCOPE_LABEL: Record<KbScope, string> = {
  project: 'THIS PROJECT',
  org: 'ORG-WIDE',
  other: 'OTHER PROJECT',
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
  const parsed = BodySchema.safeParse(body)
  if (!parsed.success || !ObjectId.isValid(parsed.data.grant_id)) {
    return NextResponse.json({ error: 'A valid grant_id is required.' }, { status: 400 })
  }

  const orgId = new ObjectId(session.user.org_id)
  const grantId = new ObjectId(parsed.data.grant_id)

  const [grant, form] = await Promise.all([
    (await grants()).findOne({ _id: grantId, org_id: orgId }),
    (await grantForms()).findOne({ grant_id: grantId, org_id: orgId }),
  ])
  if (!grant) {
    return NextResponse.json({ error: 'Grant not found.' }, { status: 404 })
  }
  if (!form) {
    return NextResponse.json({ error: 'Generate a form first.' }, { status: 404 })
  }
  const purpose = await (await purposes()).findOne({ _id: grant.purpose_id, org_id: orgId })

  const kb = await getScopedKb(orgId, grant.purpose_id)
  if (kb.length === 0) {
    return NextResponse.json(
      { error: 'Your knowledge base is empty — add entries first.' },
      { status: 400 }
    )
  }

  // Never touch what the team wrote by hand, and file fields hold a document
  // name, not prose. Everything else (empty, or filled by AI/KB) is fair game.
  const targets = form.fields.filter(
    (f) => f.type !== 'file' && !(f.source === 'team' && f.answer.trim())
  )
  if (targets.length === 0) {
    return NextResponse.json({ form: formToClient(form), matched: 0, skipped_team: form.fields.length })
  }

  const purposeBlock = purpose
    ? `PROJECT (the Purpose this grant funds)
- Name: ${purpose.name}
- Description: ${purpose.description || '(none)'}
- Focus areas: ${purpose.focus_areas.join(', ') || '(none)'}
- Geography: ${purpose.geography}`
    : 'PROJECT: (no purpose on file — rely on ORG-WIDE entries)'

  const prompt = `Fill a grant application from a nonprofit's knowledge base. Pick the best knowledge-base entry for each field and adapt it into an answer for THIS grant and THIS project.

GRANT
- Name: ${grant.name}
- Funder: ${grant.funder} (${grant.funder_type})
${grant.requirements_raw ? `- What the funder funds (align emphasis and wording to this):\n${grant.requirements_raw.slice(0, 6000)}\n` : ''}
${purposeBlock}

HOW TO USE THE KNOWLEDGE BASE — each entry is labelled:
- [THIS PROJECT] facts about the project this grant is for. Prefer these for anything about the program: goals, activities, population served, outcomes, budget, timeline, staffing for the program.
- [ORG-WIDE] facts about the organization as a whole. Use freely.
- [OTHER PROJECT] learned from a DIFFERENT project. Use ONLY for organization-level facts that are true regardless of project (legal name, EIN, founding year, history, mission, leadership, org-wide financials). NEVER use them for this project's goals, activities, population, outcomes or budget — that would put another program's details into this application.
If no suitable entry exists for a field, return kb_id null and answer "". An honest blank is better than a wrong project's answer. Do not invent facts.

${PLAIN_TEXT_RULE}

FIELDS:
${targets.map((f) => `- [${f.id}] (${f.section}) ${f.question}${f.help_text ? ` — hint: ${f.help_text}` : ''}`).join('\n')}

KNOWLEDGE BASE:
${kb.map((e) => `- [${e.id}] [${SCOPE_LABEL[e.scope]}] Q: ${e.question}\n  A: ${e.answer}`).join('\n')}

Return ONLY a JSON array (no prose, no fences) with one object per field:
[{ "field_id": string, "kb_id": string | null, "answer": string }]
Keep each answer concise, factual and written for this funder.`

  if (!(await hasCredits(orgId))) {
    return NextResponse.json(
      { error: 'Out of AI credits. Add credits from the dashboard to continue.' },
      { status: 402 }
    )
  }

  let matches: z.infer<typeof Matches>
  try {
    const client = getAnthropic()
    // Model + thinking + effort for THIS task (see lib/anthropic.ts).
    const base = requestBaseFor('match-kb')
    const response = await client.messages.create({
      ...base,
      max_tokens: 12000,
      messages: [{ role: 'user', content: prompt }],
    })
    await chargeUsage(orgId, base.model, response.usage)
    matches = Matches.parse(parseJsonFromText(textFromMessage(response)))
  } catch (err) {
    console.error('[ai/match-kb] failed:', err)
    return NextResponse.json({ error: 'Knowledge base matching failed. Please try again.' }, { status: 502 })
  }

  // Apply only to fields we asked about, with a usable answer. A kb_id must be
  // one we actually sent (this org's entries) or it is dropped.
  const targetIds = new Set(targets.map((f) => f.id))
  const validKbIds = new Set(kb.map((e) => e.id))
  const usedKb = new Set<string>()
  const updates: FieldAnswerUpdate[] = []
  for (const m of matches) {
    if (!targetIds.has(m.field_id) || !m.answer.trim()) continue
    const kbValid = m.kb_id !== null && validKbIds.has(m.kb_id)
    if (kbValid) usedKb.add(m.kb_id!)
    updates.push({
      id: m.field_id,
      answer: m.answer.trim(),
      source: 'kb',
      kb_match_id: kbValid ? new ObjectId(m.kb_id!) : null,
    })
  }

  // Per-field atomic write — can't clobber an edit saved while the AI ran.
  const updated = await updateFieldAnswers(grantId, orgId, updates, {
    preserveTeamAnswers: true,
  })

  // Usage stats on the entries we drew from (org-scoped).
  if (usedKb.size > 0) {
    await (await knowledgeBase()).updateMany(
      { _id: { $in: [...usedKb].map((id) => new ObjectId(id)) }, org_id: orgId },
      { $inc: { times_used: 1 }, $set: { last_used: new Date() } }
    )
  }

  return NextResponse.json({
    form: formToClient(updated ?? form),
    matched: updates.length,
    skipped_team: form.fields.length - targets.length,
  })
}
