import type { ObjectId } from 'mongodb'
import { knowledgeBase, orgs } from './collections'
import type { KnowledgeBaseEntry } from './types'

/**
 * Org-level AI context shared by every AI grant operation:
 *  - active "house" instructions (voice, strategy, how to position the org)
 *  - company info distilled from the knowledge base
 * Both are woven into the prompts for funding summary, form generation,
 * narrative drafting, and per-field polishing so output is consistent and
 * tailored to make the org the best fit for each grant.
 */

export async function getActiveInstructions(orgId: ObjectId): Promise<string> {
  const org = await (await orgs()).findOne({ _id: orgId })
  return (org?.ai_instructions ?? '').trim()
}

/**
 * Where a KB entry stands relative to the grant being worked on.
 *  - 'project': tied to THIS grant's Purpose — the right source for program facts.
 *  - 'org':     not tied to any Purpose — general facts about the organization.
 *  - 'other':   tied to a DIFFERENT Purpose. Its program details (goals,
 *               population, outcomes, budget) belong to another project and
 *               must not be reused here; only org-level facts are safe.
 */
export type KbScope = 'project' | 'org' | 'other'

export interface ScopedKbEntry {
  id: string
  question: string
  answer: string
  category: KnowledgeBaseEntry['category']
  scope: KbScope
}

const SCOPE_RANK: Record<KbScope, number> = { project: 0, org: 1, other: 2 }

/**
 * The org's KB, labelled by scope relative to `purposeId` and ordered
 * this-project → org-wide → other projects.
 *
 * WHY: entries learned from a submitted grant are tied to that grant's Purpose
 * (lib/kb-promote.ts). Matching used to pour the WHOLE KB into the prompt with
 * no notion of which project the current grant is for, so a youth-STEM answer
 * could fill a housing application. Labelling lets the model prefer the right
 * project and still reuse genuinely org-wide facts (EIN, history, staff).
 */
export async function getScopedKb(
  orgId: ObjectId,
  purposeId: ObjectId | null,
  limit = 200
): Promise<ScopedKbEntry[]> {
  const docs = await (await knowledgeBase())
    .find({ org_id: orgId })
    .sort({ updated_at: -1 })
    .limit(limit)
    .toArray()
  return docs
    .map((e) => {
      const scope: KbScope = !e.purpose_id
        ? 'org'
        : purposeId && e.purpose_id.equals(purposeId)
          ? 'project'
          : 'other'
      return {
        id: e._id!.toString(),
        question: e.question,
        answer: e.answer,
        category: e.category,
        scope,
      }
    })
    .sort((a, b) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope])
}

/**
 * Compact org facts from the knowledge base, for grounding prose (truncated).
 *
 * Pass the grant's `purposeId` from any grant-scoped route (narrative, LOI,
 * polish): entries from OTHER projects are then dropped, except their
 * 'mission' entries, which describe the organization rather than a program.
 * Without a purposeId (discovery, purpose tools) every entry is eligible.
 */
export async function getCompanyContext(
  orgId: ObjectId,
  limit = 40,
  purposeId?: ObjectId | null
): Promise<string> {
  let lines: string[]
  if (purposeId === undefined) {
    const kb = await (await knowledgeBase()).find({ org_id: orgId }).limit(limit).toArray()
    lines = kb.map((e) => `- ${e.question}: ${e.answer}`)
  } else {
    const kb = await getScopedKb(orgId, purposeId)
    lines = kb
      .filter((e) => e.scope !== 'other' || e.category === 'mission')
      .slice(0, limit)
      .map((e) => `- ${e.question}: ${e.answer}`)
  }
  return lines.join('\n')
}

/**
 * The org's mission statement, if it is already on file.
 *
 * Looks in the knowledge base (category 'mission') and falls back to the house
 * AI instructions. Callers should use this BEFORE asking the user to paste a
 * mission — if the org already told us, asking again is a needless chore.
 */
export async function getOrgMission(orgId: ObjectId): Promise<string> {
  const kb = await (await knowledgeBase())
    .find({ org_id: orgId, category: 'mission' })
    .limit(5)
    .toArray()
  const fromKb = kb
    .map((e) => (e.answer ?? '').trim())
    .filter(Boolean)
    .join('\n')
    .trim()
  return fromKb
}

/** A prompt block for the house instructions, or '' when none are set. */
export function instructionsBlock(instructions: string): string {
  return instructions
    ? `\nORGANIZATION INSTRUCTIONS (follow these closely — they define the voice, strategy, and how to position this organization):\n${instructions}\n`
    : ''
}

/**
 * Outputs are shown in plain-text surfaces (PDF export, email, form fields), so
 * Markdown emphasis renders as literal characters. Forbid it.
 */
export const PLAIN_TEXT_RULE =
  'Write in plain text only. Do NOT use Markdown: no ** or __ for bold, no * or _ for italics, no # headings, no backticks or bullet asterisks. For headings, use a plain capitalized line; for lists, use "- " or numbers. Never wrap words in asterisks for emphasis.'
