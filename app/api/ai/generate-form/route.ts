import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import {
  getAnthropic,
  requestBaseFor,
  textFromMessage,
  parseJsonFromText,
} from '@/lib/anthropic'
import Anthropic from '@anthropic-ai/sdk'
import { grants, grantForms } from '@/lib/collections'
import { completedPct, formToClient } from '@/lib/forms'
import { hasCredits, chargeUsage } from '@/lib/credits'
import { getActiveInstructions, instructionsBlock } from '@/lib/org-ai'
import { logActivity } from '@/lib/activity'
import {
  GUIDELINES_DATA_RULE,
  GuidelinesError,
  findGuidelinesDoc,
  guidelinesBlock,
} from '@/lib/guidelines'
import type { GrantFormField } from '@/lib/types'

/**
 * POST /api/ai/generate-form  — "the secret weapon".
 * Turns a grant's requirements into a structured application form: Claude
 * proposes the fields an applicant must complete, which we persist as a
 * GrantForm for this grant.
 *
 * TWO SOURCES, same output:
 *  - GUIDELINES DOCUMENT (preferred): the funder's own PDF/text spec, uploaded
 *    to the grant in the 'guidelines' category, is sent to the API as a native
 *    document block and the fields are the funder's actual questions. The same
 *    call extracts the requirements text, so narrative/LOI/polish align too.
 *  - REQUIREMENTS TEXT: `requirements_raw` (from Refresh-from-source, the
 *    Grants.gov summary, or typed in) when no document is on file.
 * Pass `document_id` to use a specific upload, or `use_guidelines: false` to
 * ignore any document and build from the text only.
 */
export const runtime = 'nodejs'
// Reading a long PDF is slower than a text prompt; Vercel Pro allows this.
export const maxDuration = 180

const BodySchema = z.object({
  grant_id: z.string().min(1),
  document_id: z.string().min(1).optional(),
  use_guidelines: z.boolean().default(true),
})

const FIELD_TYPES = ['text', 'textarea', 'select', 'date', 'number', 'file'] as const

// Shape Claude must return per field (we add id/answer/source/kb_match_id).
const GenField = z.object({
  question: z.string().min(1),
  type: z.enum(FIELD_TYPES).default('textarea'),
  options: z.array(z.string()).default([]),
  required: z.boolean().default(false),
  section: z.string().default('General'),
  word_limit: z.number().int().positive().nullable().default(null),
  char_limit: z.number().int().positive().nullable().default(null),
  help_text: z.string().default(''),
})
const GenFields = z.array(GenField).max(80)
/** Object form (what we ask for now); a bare array (the old form) is still accepted. */
const GenResult = z.object({
  fields: GenFields,
  requirements: z.string().default('').catch(''),
})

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
  const grantsCol = await grants()
  const grant = await grantsCol.findOne({ _id: grantId, org_id: orgId })
  if (!grant) {
    return NextResponse.json({ error: 'Grant not found.' }, { status: 404 })
  }

  // Guidelines document, if the grant has one (or the caller named one).
  let docBlock: Anthropic.DocumentBlockParam | null = null
  let docName = ''
  let docId: ObjectId | null = null
  if (parsed.data.use_guidelines) {
    try {
      const doc = await findGuidelinesDoc(orgId, grantId, parsed.data.document_id)
      if (doc) {
        docBlock = await guidelinesBlock(doc)
        docName = doc.name
        docId = doc._id!
      }
    } catch (err) {
      if (err instanceof GuidelinesError) {
        return NextResponse.json({ error: err.message }, { status: err.status })
      }
      throw err
    }
  }

  const instructions = await getActiveInstructions(orgId)
  const fieldSpec = `Return ONLY a JSON object (no prose, no markdown fences) with EXACTLY these keys:
{
  "requirements": string,        // see below
  "fields": [{
    "question": string,            // the prompt shown to the applicant
    "type": "text"|"textarea"|"select"|"date"|"number"|"file",
    "options": string[],           // only for "select", else []
    "required": boolean,
    "section": string,             // e.g. "Organization", "Project Narrative", "Budget"
    "word_limit": number | null,
    "char_limit": number | null,
    "help_text": string            // short guidance, may be ""
  }]
}
All string values (question, help_text, options, requirements) must be plain text — no Markdown, asterisks (**), or backticks.`

  const prompt = docBlock
    ? `${GUIDELINES_DATA_RULE}

You are a grant-application expert. Using the attached guidelines document for the grant below, produce the application form a nonprofit must complete to apply. Group related fields into sections.
${instructionsBlock(instructions)}
GRANT
- Name: ${grant.name}
- Funder: ${grant.funder} (${grant.funder_type})

RULES FOR THE FIELDS
- Use the funder's OWN questions, section names, ordering, word/character limits and required markers wherever the document states them. Do not paraphrase a question that the document gives verbatim.
- Include every attachment the document asks for as a "file" field (budget, IRS letter, board list, letters of support, and so on).
- Only add a field the document does not mention when it is clearly implied (for example contact details on a form that has none).
- "requirements" must be a faithful plain-text digest of the document for the applicant: what the funder funds, who is eligible, what they evaluate, restrictions, amounts, deadlines and submission instructions. 150-500 words.

${fieldSpec}`
    : `You are a grant-application expert. Based on the grant below, produce the list of application fields a nonprofit would need to complete. Group related fields into sections.
${instructionsBlock(instructions)}
GRANT
- Name: ${grant.name}
- Funder: ${grant.funder} (${grant.funder_type})
- Requirements / notes: ${grant.requirements_raw || grant.notes || '(none provided — infer a standard application for this funder type)'}

Aim for the real fields this funder type expects (org info, project narrative, goals/outcomes, budget, etc.). 8–25 fields is typical. Set "requirements" to "" (the text above is already on file).

${fieldSpec}`

  if (!(await hasCredits(orgId))) {
    return NextResponse.json(
      { error: 'Out of AI credits. Add credits from the dashboard to continue.' },
      { status: 402 }
    )
  }

  let genFields: z.infer<typeof GenFields>
  let extractedRequirements = ''
  try {
    const client = getAnthropic()
    // Model + thinking + effort for THIS task (see lib/anthropic.ts).
    const base = requestBaseFor('generate-form')
    const response = await client.messages.create({
      ...base,
      max_tokens: 16000,
      messages: [
        {
          role: 'user',
          // Document FIRST, then the instructions (the API's documented order).
          content: docBlock ? [docBlock, { type: 'text', text: prompt }] : prompt,
        },
      ],
    })
    await chargeUsage(orgId, base.model, response.usage)
    const raw = parseJsonFromText<unknown>(textFromMessage(response))
    if (Array.isArray(raw)) {
      genFields = GenFields.parse(raw)
    } else {
      const obj = GenResult.parse(raw)
      genFields = obj.fields
      extractedRequirements = obj.requirements.trim()
    }
  } catch (err) {
    // A document the API can't take (too many pages, corrupt PDF) comes back
    // as a 400 — say so in words rather than leaking the raw body.
    if (err instanceof Anthropic.BadRequestError && docBlock) {
      return NextResponse.json(
        { error: `The AI could not read "${docName}". It may exceed 600 pages or be a scanned image without text. Try a smaller or text-based PDF.` },
        { status: 422 }
      )
    }
    const raw = err instanceof Error ? err.message : ''
    const isUpstreamBody = /^\d{3}\s*[{[]/.test(raw.trim())
    return NextResponse.json(
      { error: !raw || isUpstreamBody ? 'Form generation failed. Please try again.' : raw },
      { status: 502 }
    )
  }

  // The guidelines digest becomes "what they fund" so narrative, LOI and
  // polish all align to the real spec — the user can still edit it after.
  if (docBlock && extractedRequirements) {
    await grantsCol.updateOne(
      { _id: grantId, org_id: orgId },
      { $set: { requirements_raw: extractedRequirements.slice(0, 20000), updated_at: new Date() } }
    )
  }

  // Build persisted fields + the section list (in first-seen order).
  const fields: GrantFormField[] = genFields.map((f) => ({
    id: randomUUID(),
    question: f.question,
    type: f.type,
    options: f.options,
    answer: '',
    source: 'empty',
    kb_match_id: null,
    required: f.required,
    section: f.section,
    word_limit: f.word_limit,
    char_limit: f.char_limit,
    help_text: f.help_text,
  }))
  const sections = [...new Set(fields.map((f) => f.section))]

  const now = new Date()
  const formsCol = await grantForms()
  await formsCol.updateOne(
    { grant_id: grantId, org_id: orgId },
    {
      $set: {
        fields,
        sections,
        generated_at: now,
        last_updated: now,
        completed_pct: completedPct(fields),
        generated_from: docBlock ? 'guidelines' : 'requirements',
        source_document_id: docId,
        source_document_name: docName,
      },
      $setOnInsert: { narrative_draft: '', narrative_generated_at: null, loi_draft: '' },
    },
    { upsert: true }
  )

  await logActivity({
    grant_id: grantId,
    org_id: orgId,
    user_id: new ObjectId(session.user.id),
    type: 'form_generated',
    detail: docBlock
      ? `Generated a ${fields.length}-field application form from "${docName}".`
      : `Generated a ${fields.length}-field application form.`,
  })

  const form = await formsCol.findOne({ grant_id: grantId, org_id: orgId })
  return NextResponse.json({
    form: formToClient(form!),
    source: docBlock ? 'guidelines' : 'requirements',
    requirements_updated: Boolean(docBlock && extractedRequirements),
  })
}
