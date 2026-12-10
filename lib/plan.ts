import type { Plan } from './types'

/**
 * Plan tiers and their limits. The member cap is the example gate enforced in
 * /api/team; add more limits here (purposes, AI runs, etc.) as needed.
 * Member caps are a sensible default — adjust freely.
 */
export const PLANS: Record<Plan, { label: string; price: string; members: number }> = {
  free: { label: 'Free', price: '$0', members: 2 },
  basic: { label: 'Basic', price: '$5/mo', members: 10 },
  pro: { label: 'Pro', price: '$25/mo', members: Number.POSITIVE_INFINITY },
}

export function memberLimit(plan: Plan): number {
  return PLANS[plan]?.members ?? PLANS.free.members
}

/**
 * Plans whose members may open in-app support threads. Free orgs see the
 * support email address instead. One place to change when the rollout policy
 * changes (e.g. open it to everyone).
 */
export const SUPPORT_PLANS: readonly Plan[] = ['basic', 'pro']

export function canOpenSupport(plan: Plan): boolean {
  return SUPPORT_PLANS.includes(plan)
}
