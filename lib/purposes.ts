import { ObjectId } from 'mongodb'
import { purposes } from '@/lib/collections'

/**
 * Resolve a client-supplied purpose id to one THIS org owns.
 *
 * WHY: a Purpose ties knowledge-base entries and grants together — the AI
 * form filler (match-kb) prefers entries from the grant's own project, so a
 * wrong tie quietly feeds another program's facts into an application. Any
 * route that accepts a purpose id (KB create/edit, grant edit) must therefore
 * check ownership, not just that the string parses as an ObjectId. Checking
 * only `ObjectId.isValid` would let a client tag entries with another
 * tenant's purpose id (harmless to read, but sloppy, and it breaks the
 * grouping the UI relies on).
 *
 * Returns:
 *   { ok: true, id: null }      → '' / null / undefined: org-wide, no project
 *   { ok: true, id: ObjectId }  → a purpose of this org
 *   { ok: false }               → malformed id or not this org's purpose
 */
export async function resolveOwnedPurposeId(
  orgId: ObjectId,
  raw: string | null | undefined
): Promise<{ ok: true; id: ObjectId | null; name: string | null } | { ok: false }> {
  if (!raw) return { ok: true, id: null, name: null }
  if (!ObjectId.isValid(raw)) return { ok: false }
  const found = await (await purposes()).findOne(
    { _id: new ObjectId(raw), org_id: orgId },
    { projection: { _id: 1, name: 1 } }
  )
  if (!found) return { ok: false }
  return { ok: true, id: found._id!, name: found.name }
}

export const UNKNOWN_PURPOSE_MESSAGE = 'That project does not exist in your organization.'
