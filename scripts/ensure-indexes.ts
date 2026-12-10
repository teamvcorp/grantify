/**
 * Create every MongoDB index the app relies on. Platform-wide, idempotent,
 * safe to re-run. This is the ONLY thing it does — no org, no user, no sample
 * data — so it is the right command for a production database.
 *
 * Run:  npm run indexes
 *   (which is: tsx --env-file=.env.local scripts/ensure-indexes.ts)
 *
 * Requires in .env.local: MONGODB_URI. Nothing else.
 */
import { getClient } from '../lib/mongodb'
import { ensureIndexes } from '../lib/indexes'

ensureIndexes((line) => console.log(line))
  .then(() => console.log('All indexes ensured.'))
  .catch((err) => {
    // Message only: the full error object can include the Mongo host.
    console.error('Failed:', err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
  .finally(async () => {
    const client = await getClient().catch(() => null)
    await client?.close()
  })
