import { NextResponse } from 'next/server'
import { grants, orgs, purposes, supportThreads, users } from '@/lib/collections'
import { logAdminAction, parseId, requirePlatformAdmin } from '@/lib/admin'
import { addCredits, getCreditCents } from '@/lib/credits'
import { AdminOrgPatch } from '@/lib/schemas'
import { threadToClient } from '@/lib/support'

/**
 * /api/admin/orgs/[id]
 *   GET   → org detail: members, counts, credits, recent support threads
 *   PATCH → plan override and/or credit adjustment (audited, reason required)
 * CROSS-ORG BY DESIGN: gated by requirePlatformAdmin().
 */
export const runtime = 'nodejs'

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res
  const p = parseId((await params).id)
  if (!p.ok) return p.res

  const org = await (await orgs()).findOne({ _id: p.id }, { projection: { logo_url: 0 } })
  if (!org) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const [members, grantCount, purposeCount, credits, threads] = await Promise.all([
    (await users())
      .find({ org_id: p.id }, { projection: { password_hash: 0 } })
      .sort({ created_at: 1 })
      .toArray(),
    (await grants()).countDocuments({ org_id: p.id }),
    (await purposes()).countDocuments({ org_id: p.id }),
    getCreditCents(p.id),
    (await supportThreads()).find({ org_id: p.id }).sort({ last_message_at: -1 }).limit(10).toArray(),
  ])

  return NextResponse.json({
    org: {
      id: org._id!.toString(),
      name: org.name,
      ein: org.ein,
      plan: org.plan,
      ai_credits_cents: credits,
      ai_spent_cents: org.ai_spent_cents ?? 0,
      ai_instructions_set: Boolean(org.ai_instructions),
      stripe_customer_id: org.stripe_customer_id,
      stripe_subscription_id: org.stripe_subscription_id,
      plan_expires_at: org.plan_expires_at?.toISOString() ?? null,
      created_at: org.created_at.toISOString(),
      grant_count: grantCount,
      purpose_count: purposeCount,
    },
    members: members.map((u) => ({
      id: u._id!.toString(),
      email: u.email,
      name: u.name,
      role: u.role,
      platform_admin: u.platform_admin === true,
      last_login: u.last_login?.toISOString() ?? null,
      created_at: u.created_at.toISOString(),
      welcome_email_sent_at: u.welcome_email_sent_at?.toISOString() ?? null,
    })),
    threads: threads.map(threadToClient),
  })
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return gate.res
  const p = parseId((await params).id)
  if (!p.ok) return p.res

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const parsed = AdminOrgPatch.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' }, { status: 400 })
  }

  const col = await orgs()
  const org = await col.findOne({ _id: p.id }, { projection: { name: 1, plan: 1 } })
  if (!org) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const target = { collection: 'orgs', id: p.id.toString() }
  const { plan, credits_delta_cents, reason } = parsed.data

  if (plan !== undefined && plan !== org.plan) {
    await col.updateOne({ _id: p.id }, { $set: { plan } })
    await logAdminAction(gate.admin, 'org.plan_set', `${org.name}: ${org.plan} → ${plan}. ${reason}`, target)
  }
  if (credits_delta_cents !== undefined && credits_delta_cents !== 0) {
    // addCredits handles the balance backfill for legacy orgs; a negative
    // delta deducts. It is the same path the Stripe webhook uses.
    await addCredits(p.id, credits_delta_cents)
    const dollars = (credits_delta_cents / 100).toFixed(2)
    await logAdminAction(gate.admin, 'org.credits_adjust', `${org.name}: ${credits_delta_cents > 0 ? '+' : ''}$${dollars}. ${reason}`, target)
  }

  const after = await col.findOne({ _id: p.id }, { projection: { plan: 1 } })
  return NextResponse.json({ plan: after?.plan ?? org.plan, ai_credits_cents: await getCreditCents(p.id) })
}
