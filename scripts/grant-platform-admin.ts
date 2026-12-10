/**
 * Grant or revoke the PLATFORM admin flag for one user.
 *
 * This is the only way to create the FIRST platform admin: the flag is not
 * settable from any customer-facing form or API, and the admin Users page
 * itself requires the flag. Run it against the production database (MONGODB_URI
 * in .env.local) after the user has registered.
 *
 * Run:  npm run admin:grant -- someone@example.com
 *       npm run admin:grant -- someone@example.com --revoke
 *
 * Distinct from the org `role` field: this does not change what the user may
 * do inside their own org; it only lets them open /admin.
 */
import { getClient } from '../lib/mongodb'
import { users } from '../lib/collections'

async function main() {
  const args = process.argv.slice(2)
  const revoke = args.includes('--revoke')
  const email = args.find((a) => !a.startsWith('--'))?.trim().toLowerCase()
  if (!email || !email.includes('@')) {
    console.error('usage: npm run admin:grant -- <email> [--revoke]')
    process.exit(1)
  }

  const col = await users()
  const user = await col.findOne({ email }, { projection: { _id: 1, name: 1, platform_admin: 1 } })
  if (!user) {
    console.error(`No user with email ${email}. They must register first.`)
    process.exit(1)
  }

  const next = !revoke
  if ((user.platform_admin === true) === next) {
    console.log(`${email} is already ${next ? 'a platform admin' : 'not a platform admin'}. No change.`)
    return
  }
  await col.updateOne({ _id: user._id }, next ? { $set: { platform_admin: true } } : { $unset: { platform_admin: '' } })
  console.log(`${next ? 'Granted' : 'Revoked'} platform admin for ${email} (${user.name}).`)
  console.log('Takes effect on their next request after at most 60 seconds (session revalidation).')
}

main()
  .catch((err) => {
    // Print only the message: the full error object can include the Mongo host.
    console.error('Failed:', err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
  .finally(async () => {
    try {
      await (await getClient()).close()
    } catch {
      // ignore
    }
  })
