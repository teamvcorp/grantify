import type { ObjectId } from 'mongodb'
import { grantForms } from './collections'
import { completedPct } from './forms'
import type { FieldSource, GrantForm } from './types'

/**
 * Atomic, per-field writes to a GrantForm. SERVER-ONLY.
 *
 * WHY: every writer used to read the whole form, change one field in memory and
 * `$set` the ENTIRE fields array back. Two writes in flight at once (autosave on
 * blur while a KB match or polish finishes, or two teammates in one grant) meant
 * the later write silently erased the earlier one — "my edits didn't save".
 *
 * Here each answer is written in place with a positional filter
 * (`fields.$[f0].answer`), so a write only ever touches the fields it names.
 */

export interface FieldAnswerUpdate {
  id: string
  answer: string
  source: FieldSource
  /** Only set by KB matching; omit to leave the stored value alone. */
  kb_match_id?: ObjectId | null
}

export async function updateFieldAnswers(
  grantId: ObjectId,
  orgId: ObjectId,
  updates: FieldAnswerUpdate[],
  opts: {
    /**
     * Machine writers (KB match) pass true: a field the team has written in
     * is skipped AT WRITE TIME, so an edit autosaved while the AI was running
     * still wins even though the AI read the form before it.
     */
    preserveTeamAnswers?: boolean
  } = {}
): Promise<GrantForm | null> {
  const col = await grantForms()
  const filter = { grant_id: grantId, org_id: orgId } // ORG-SCOPED

  // Last write per id wins; two filters for one id would make Mongo reject the
  // update as a conflicting path.
  const unique = [...new Map(updates.map((u) => [u.id, u])).values()]
  if (unique.length === 0) return col.findOne(filter)

  const set: Record<string, unknown> = { last_updated: new Date() }
  const arrayFilters: Record<string, unknown>[] = []
  unique.forEach((u, i) => {
    const f = `f${i}` // arrayFilter identifiers must start with a lowercase letter
    set[`fields.$[${f}].answer`] = u.answer
    set[`fields.$[${f}].source`] = u.source
    if (u.kb_match_id !== undefined) set[`fields.$[${f}].kb_match_id`] = u.kb_match_id
    arrayFilters.push(
      opts.preserveTeamAnswers
        ? {
            [`${f}.id`]: u.id,
            // Not team-written, or team-written but cleared back to empty.
            $or: [{ [`${f}.source`]: { $ne: 'team' } }, { [`${f}.answer`]: '' }],
          }
        : { [`${f}.id`]: u.id }
    )
  })

  const updated = await col.findOneAndUpdate(
    filter,
    { $set: set },
    { arrayFilters, returnDocument: 'after' }
  )
  if (!updated) return null

  // Recompute from the doc we just got back. A concurrent write can make this
  // momentarily stale, but the next write recomputes it, so it converges.
  const pct = completedPct(updated.fields)
  if (pct !== updated.completed_pct) {
    await col.updateOne(filter, { $set: { completed_pct: pct } })
    updated.completed_pct = pct
  }
  return updated
}
