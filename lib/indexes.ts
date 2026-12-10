import { getDb } from './mongodb'

/**
 * The ONE definition of every MongoDB index the app relies on.
 *
 * Indexes are per collection, not per org: creating them once serves every
 * tenant. `createIndex` is idempotent (an existing identical index is a no-op),
 * so this is safe to run on every deploy or whenever a new index is added.
 *
 * Run standalone with `npm run indexes` (needs only MONGODB_URI). The dev seed
 * (`npm run seed`) also calls this before it bootstraps sample data.
 *
 * Add a line here whenever a new query path ships; never create indexes
 * ad hoc elsewhere, so this file stays the complete list.
 */
export async function ensureIndexes(log: (line: string) => void = () => {}): Promise<void> {
  const db = await getDb()
  const specs: {
    collection: string
    keys: Record<string, 1 | -1>
    options?: { unique?: boolean; expireAfterSeconds?: number }
  }[] = [
    // Unique login identity.
    { collection: 'users', keys: { email: 1 }, options: { unique: true } },
    // One-time email codes: lookup by email+purpose; Mongo deletes expired rows.
    { collection: 'login_codes', keys: { email: 1, purpose: 1 } },
    { collection: 'login_codes', keys: { expires_at: 1 }, options: { expireAfterSeconds: 0 } },
    // Tenant-scoped read paths (every query filters by org_id — see NOTES.md).
    { collection: 'users', keys: { org_id: 1 } },
    { collection: 'purposes', keys: { org_id: 1 } },
    { collection: 'grants', keys: { org_id: 1, purpose_id: 1 } },
    { collection: 'grants', keys: { org_id: 1, status: 1 } },
    { collection: 'knowledge_base', keys: { org_id: 1 } },
    { collection: 'documents', keys: { org_id: 1, grant_id: 1 } },
    // Discovery leads: the per-purpose list, and one lead per URL per purpose
    // so re-running discovery updates instead of duplicating.
    { collection: 'grant_leads', keys: { org_id: 1, purpose_id: 1, state: 1 } },
    { collection: 'grant_leads', keys: { org_id: 1, purpose_id: 1, url_key: 1 }, options: { unique: true } },
    { collection: 'activities', keys: { org_id: 1, grant_id: 1 } },
    // Support messaging (customer list, admin inbox, thread view).
    { collection: 'support_threads', keys: { org_id: 1, last_message_at: -1 } },
    { collection: 'support_threads', keys: { status: 1, last_message_at: -1 } },
    { collection: 'support_messages', keys: { thread_id: 1, created_at: 1 } },
    // Platform admin audit log, newest first.
    { collection: 'admin_audit', keys: { created_at: -1 } },
  ]

  for (const s of specs) {
    const name = await db.collection(s.collection).createIndex(s.keys, s.options ?? {})
    log(`✓ ${s.collection}.${name}`)
  }
}
