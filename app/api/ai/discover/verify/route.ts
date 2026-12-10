import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import {
  getAnthropic,
  requestBaseFor,
  WEB_FETCH_TOOL,
  textFromMessage,
  parseJsonFromText,
} from '@/lib/anthropic'
import { purposes } from '@/lib/collections'
import { instructionsBlock } from '@/lib/org-ai'
import { hasCredits, chargeUsage } from '@/lib/credits'
import {
  Candidate,
  DiscoveredGrant,
  isFetchableUrl,
  loadExistingKeys,
  loadOrgContext,
  qualifyOne,
} from '@/lib/discovery'
import { leadToClient, upsertFunderLead, upsertGrantLead } from '@/lib/leads'

/**
 * POST /api/ai/discover/verify — PHASE 2: verify ONE candidate from phase 1.
 *
 * Opens the candidate's real page with web_fetch, confirms the funder, deadline
 * and eligibility, then applies the server-side qualification gate (live link,
 * deadline rule, eligibility present, not already imported). Returns either the
 * qualified grant or the reason it was excluded.
 *
 * One candidate per request is the whole point: the previous single-request
 * design verified all six inline and blew past Vercel's 300s cap, losing every
 * result. Now each request is small, the client renders results as they land,
 * and a failure costs one candidate instead of the entire run.
 *
 * SECURITY: the candidate comes from the CLIENT, so its URL is untrusted input.
 * `isFetchableUrl` (lib/discovery.ts) blocks non-http(s), localhost and private
 * /link-local addresses before the server ever fetches it — otherwise this would
 * be an SSRF probe. The Purpose and org context stay org-scoped.
 */

export const runtime = 'nodejs'
// One page fetch plus one short model turn — far inside the limit by design.
export const maxDuration = 120

const BodySchema = z.object({
  purpose_id: z.string().min(1),
  candidate: Candidate,
})

function buildPrompt(
  candidate: Candidate,
  p: { name: string; description: string; focus_areas: string[]; geography: string },
  org: { name: string; ein: string; instructions: string; company: string }
): string {
  const companyBlock = org.company
    ? `\nORGANIZATION KNOWLEDGE (facts about this nonprofit — use to judge eligibility):\n${org.company}\n`
    : ''

  return `Verify ONE grant opportunity for a US nonprofit by opening its real page.

APPLICANT ORGANIZATION
- Name: ${org.name}
- EIN: ${org.ein || '(not provided)'}
${instructionsBlock(org.instructions)}${companyBlock}
PURPOSE THIS MUST FIT
- Name: ${p.name}
- Description: ${p.description}
- Focus areas: ${p.focus_areas.join(', ') || '(none specified)'}
- Geography: ${p.geography}

CANDIDATE TO VERIFY
- Name: ${candidate.name}
- Funder: ${candidate.funder}
- URL: ${candidate.url}

METHOD (do this for real — do not skip): use web_fetch to OPEN that URL and read the page. Report what the page actually says about the funder, the deadline, the amounts and who may apply. If the page will not load, follow at most one obvious link to the program page.

REPORT, DO NOT GATEKEEP. This is the most important instruction here.
Your job is to describe the opportunity accurately, NOT to decide whether it is worth showing. A real grant program is useful to the user even when its current round is closed — most foundation grants are ANNUAL, so a page saying "applications closed March 1, reopening in the fall" is a genuine, fundable opportunity to prepare for, not a dead end. Return "verified": true for any real grant program on a real funder's page, and record its true state in "deadline_kind".

Use "verified": false ONLY when the page is not a grant program at all — it does not load, it is an unrelated page, the program has been permanently discontinued, or the opportunity appears to be fabricated.

Never invent a funder, URL, deadline, amount or eligibility. If the page does not state something, use null or "" — an honest blank is far more useful than a guess.

Return ONLY a JSON object (no prose, no markdown fences).

For a real grant program, return EXACTLY these keys:
{
  "verified": true,
  "name": string,
  "funder": string,
  "funder_type": "federal" | "foundation" | "state" | "corporate" | "other",
  "amount_min": number | null,        // null if the funder does not publish it
  "amount_max": number | null,
  "deadline_kind": "fixed" | "rolling" | "annual" | "unknown",
      // "fixed"   — a specific date is stated (give it even if it has PASSED;
      //             a passed date tells us this is an annual program)
      // "rolling" — explicitly accepted year-round
      // "annual"  — recurs each year but no date is posted right now
      // "unknown" — the page simply does not say
  "deadline": string | null,          // ISO "YYYY-MM-DD" when "fixed", else null
  "next_cycle": string | null,        // e.g. "applications reopen December 2026", if stated
  "url": string,                      // the application/info URL an applicant would use
  "source_url": string,               // the exact page you opened
  "eligibility": string,              // who may apply, FROM THE PAGE ("" if not stated)
  "focus_areas": string[],
  "summary": string,                  // 1-2 sentences on what the program funds
  "fit_score": number | null,         // 0-100: how well THIS organization fits, judged
                                      // against the ORGANIZATION KNOWLEDGE above and the
                                      // purpose. null only if the page says too little to judge.
  "fit_reasons": string[],            // up to 4 short, concrete reasons it fits (plain text)
  "concerns": string[]                // up to 4 short, concrete reasons it might NOT
                                      // (eligibility gaps, geography, size, timing). "" is fine.
}

FIT SCORING GUIDE: 85-100 = eligibility clearly met and the program funds exactly this work in this geography; 60-84 = good fit with one open question; 35-59 = partial fit, worth a look; below 35 = a real program but a stretch for this applicant. Score the FIT, not the quality of the page.

If this is NOT a real grant program (page won't load, unrelated page, permanently discontinued, or fabricated), return:
{ "verified": false, "reason": string }

Remember: a closed or undated round is reported, not rejected.`
}

/** The model answers with one of two shapes; the discriminant is `verified`. */
const VerifyResponse = z.union([
  z.object({ verified: z.literal(true) }).passthrough(),
  z.object({ verified: z.literal(false), reason: z.string().default('could not be confirmed') }),
])

export async function POST(req: Request) {
  try {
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
    if (!parsed.success || !ObjectId.isValid(parsed.data.purpose_id)) {
      return NextResponse.json(
        { error: 'A valid purpose_id and candidate are required.' },
        { status: 400 }
      )
    }
    const { candidate } = parsed.data

    // Reject an unfetchable/private-network URL before spending anything on it.
    // Not saved as a lead either: a URL we refuse to fetch is not one we want
    // to hand the user as a link to open.
    if (!(await isFetchableUrl(candidate.url))) {
      return NextResponse.json({ verified: false, reason: 'link did not resolve' })
    }

    const orgId = new ObjectId(session.user.org_id)
    const purposesCol = await purposes()
    const purpose = await purposesCol.findOne({
      _id: new ObjectId(parsed.data.purpose_id),
      org_id: orgId, // ORG-SCOPED — never by id alone
    })
    if (!purpose) {
      return NextResponse.json({ error: 'Purpose not found.' }, { status: 404 })
    }

    if (!(await hasCredits(orgId))) {
      return NextResponse.json(
        { error: 'Out of AI credits. Add credits from the dashboard to continue.' },
        { status: 402 }
      )
    }

    const [org, existingKeys] = await Promise.all([
      loadOrgContext(orgId),
      loadExistingKeys(orgId),
    ])

    const client = getAnthropic()
    const messages: Parameters<typeof client.messages.create>[0]['messages'] = [
      { role: 'user', content: buildPrompt(candidate, purpose, org) },
    ]
    // Model + thinking + effort for THIS task (see lib/anthropic.ts).
    const base = requestBaseFor('verify')
    const createParams = {
      ...base,
      max_tokens: 3500,
      // Two uses: the candidate page, plus one hop if it redirects to the real
      // program page. Bounded so a single candidate can't run long.
      tools: [{ ...WEB_FETCH_TOOL, max_uses: 2 }],
      messages,
    }

    let response = await client.messages.create(createParams)
    await chargeUsage(orgId, base.model, response.usage)

    // Resume across server-tool pauses, carrying the container id (see NOTES.md).
    let guard = 0
    while (response.stop_reason === 'pause_turn' && guard++ < 4) {
      const containerId = response.container?.id ?? null
      messages.push({ role: 'assistant', content: response.content })
      response = await client.messages.create({
        ...createParams,
        ...(containerId ? { container: containerId } : {}),
      })
      await chargeUsage(orgId, base.model, response.usage)
    }
    /**
     * A candidate we can't confirm is a normal outcome, not an error — the
     * client keeps going through the rest of the list either way. It is kept
     * as a FUNDER lead (not discarded): a page that refuses a bot is usually
     * still a real funder worth opening by hand. "Already in your pipeline"
     * is the one case that saves nothing — the user has it already.
     */
    const purposeOid = purpose._id!
    async function demote(reason: string) {
      if (reason === 'already in your pipeline') {
        return NextResponse.json({ verified: false, reason })
      }
      const saved = await upsertFunderLead(orgId, purposeOid, {
        funder: candidate.funder,
        name: candidate.name,
        url: candidate.url,
        focus: candidate.name,
        cycle: "couldn't be read automatically — check directly",
        funder_type: 'other',
        note: reason,
      }).catch(() => null)
      return NextResponse.json({
        verified: false,
        reason,
        lead: saved ? leadToClient(saved) : null,
      })
    }

    if (response.stop_reason === 'pause_turn') return demote('verification timed out')

    let raw: unknown
    try {
      raw = parseJsonFromText<unknown>(textFromMessage(response))
    } catch {
      return demote('no readable answer')
    }
    const outcome = VerifyResponse.safeParse(raw)
    if (!outcome.success) return demote('could not be confirmed')
    if (outcome.data.verified === false) return demote(outcome.data.reason)

    const shape = DiscoveredGrant.safeParse(raw)
    if (!shape.success) return demote('incomplete details')

    const qualified = await qualifyOne(shape.data, existingKeys)
    if (!qualified.ok) return demote(qualified.reason)

    // PERSIST as a lead so it survives reload and accumulates across runs.
    const lead = await upsertGrantLead(orgId, purposeOid, {
      ...qualified.grant,
      source_url: shape.data.source_url,
    })
    return NextResponse.json({ verified: true, grant: qualified.grant, lead: leadToClient(lead) })
  } catch (err) {
    console.error('[ai/discover/verify] failed:', err)
    const raw = err instanceof Error ? err.message : ''
    const isUpstreamBody = /^\d{3}\s*[{[]/.test(raw.trim())
    const message =
      !raw || isUpstreamBody ? 'Verification failed. Please try again.' : raw
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
