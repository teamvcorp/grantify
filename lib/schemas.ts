import { z } from 'zod'
import { isSafeImageDataUri } from './html'

/**
 * Shared request validators. Keeping them here (rather than inline in each route)
 * avoids drift between the create and update paths.
 */

export const FUNDER_TYPES = ['federal', 'foundation', 'state', 'corporate', 'other'] as const
export const DEADLINE_KINDS = ['fixed', 'rolling', 'annual', 'unknown'] as const
export const DISCOVERY_TIERS = ['open', 'recurring', 'unconfirmed'] as const

/** Input shape for creating/updating a Purpose (org_id + timestamps are server-set). */
export const PurposeInput = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  description: z.string().trim().max(2000).default(''),
  focus_areas: z.array(z.string().trim().min(1)).max(20).default([]),
  geography: z.string().trim().max(80).default('national'),
  target_amount: z.number().int().min(0).max(1_000_000_000).default(0),
  grant_types: z.array(z.enum(FUNDER_TYPES)).default([]),
})

export type PurposeInput = z.infer<typeof PurposeInput>

export const GRANT_STATUSES = [
  'discovered',
  'reviewing',
  'active',
  'submitted',
  'awarded',
  'rejected',
  'archived',
] as const

/** Input for creating/importing a Grant (org_id + timestamps are server-set). */
export const GrantInput = z.object({
  purpose_id: z.string().min(1),
  name: z.string().trim().min(1).max(300),
  funder: z.string().trim().max(200).default(''),
  funder_type: z.enum(FUNDER_TYPES),
  amount_min: z.number().min(0).default(0),
  amount_max: z.number().min(0).default(0),
  status: z.enum(GRANT_STATUSES).default('discovered'),
  phase: z.number().int().min(1).max(6).default(1),
  // ISO date string or null; converted to Date server-side.
  deadline_full: z.string().nullable().default(null),
  url: z.string().trim().max(2000).default(''),
  requirements_raw: z.string().max(20000).default(''),
  focus_areas: z.array(z.string().trim().min(1)).max(30).default([]),
  notes: z.string().max(5000).default(''),
  discovered_by: z.enum(['ai', 'manual']).default('manual'),
  grantsgov_id: z.string().nullable().default(null),
  // Discovery carry-over (all optional so manual/federal imports are unchanged).
  deadline_kind: z.enum(DEADLINE_KINDS).default('unknown'),
  next_cycle: z.string().trim().max(500).nullable().default(null),
  discovery_status: z.enum(DISCOVERY_TIERS).nullable().default(null),
  source_url: z.string().trim().max(2000).default(''),
  eligibility: z.string().max(10000).default(''),
  fit_score: z.number().int().min(0).max(100).nullable().default(null),
  fit_reasons: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
})
export type GrantInput = z.infer<typeof GrantInput>

/** Lead state changes a user can make (import has its own route). */
export const LeadPatch = z.object({ state: z.enum(['new', 'dismissed']) })

/** Partial update — tracker (status/phase/notes) + submission details. */
export const GrantPatch = z
  .object({
    status: z.enum(GRANT_STATUSES),
    phase: z.number().int().min(1).max(6),
    notes: z.string().max(5000),
    // "What they fund" / funder intent — also read by the AI form + narrative.
    requirements_raw: z.string().max(20000),
    eligibility: z.string().max(10000),
    deadline_kind: z.enum(DEADLINE_KINDS),
    next_cycle: z.string().trim().max(500).nullable(),
    url: z.string().trim().max(2000),
    // ISO date strings (or null to clear); converted to Date server-side.
    deadline_loi: z.string().nullable(),
    deadline_full: z.string().nullable(),
    deadline_report: z.string().nullable(),
    // Move the grant to another Purpose/project. Ownership is checked in the
    // route (lib/purposes.ts) — the AI form filler reads this to pick the
    // right knowledge-base entries, so it must never point at a foreign id.
    purpose_id: z.string().trim().min(1).max(64),
  })
  .partial()

export const KB_CATEGORIES = [
  'mission',
  'financials',
  'programs',
  'outcomes',
  'demographics',
  'other',
] as const

/** Input for creating/updating a Knowledge Base entry (reusable Q&A). */
export const KbInput = z.object({
  question: z.string().trim().min(1).max(500),
  answer: z.string().trim().min(1).max(10000),
  category: z.enum(KB_CATEGORIES).default('other'),
  tags: z.array(z.string().trim().min(1)).max(20).default([]),
  // Optional Purpose/project tie. '' or null = org-wide.
  purpose_id: z.string().nullable().optional(),
})
export type KbInput = z.infer<typeof KbInput>

export const USER_ROLES = ['admin', 'member', 'viewer'] as const

/** Organization profile edits (admin only). */
export const OrgUpdate = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  ein: z.string().trim().max(20).optional(),
  // House instructions fed into every AI grant operation.
  ai_instructions: z.string().max(5000).optional(),
  // Logo as a data URI (or '' to clear). ~700k chars ≈ a ~500KB image.
  // Whole-value match (see lib/html.ts): a prefix check let an attribute
  // break-out through, which became stored XSS in the print/email HTML.
  logo_url: z
    .string()
    .max(700000)
    .refine((v) => v === '' || isSafeImageDataUri(v), {
      message: 'Logo must be a PNG, JPG, GIF or WebP image.',
    })
    .optional(),
  // Opt out of the monthly feedback email (see /api/cron/feedback-emails).
  feedback_emails_opt_out: z.boolean().optional(),
})

/** Public self-serve registration — creates a new org + its first admin user. */
export const RegisterInput = z.object({
  name: z.string().trim().min(1, 'Your name is required').max(120),
  org_name: z.string().trim().min(1, 'Organization name is required').max(200),
  email: z.email('Enter a valid email').trim().toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
})

/** Add a team member (admin only). */
export const MemberInput = z.object({
  email: z.email(),
  name: z.string().trim().min(1).max(120),
  role: z.enum(USER_ROLES).default('member'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
})

/** Change a member's role and/or reset their password (admin only). */
export const MemberPatch = z
  .object({
    role: z.enum(USER_ROLES).optional(),
    password: z.string().min(8, 'Password must be at least 8 characters').max(200).optional(),
  })
  .refine((d) => d.role !== undefined || d.password !== undefined, {
    message: 'Provide a role or a password.',
  })

export const DOCUMENT_CATEGORIES = [
  'irs_letter',
  'financials',
  'board_list',
  'org_chart',
  'narrative',
  'budget',
  'support_letter',
  'guidelines',
  'other',
] as const

/** Replace a grant's budget (full PUT — items + notes). */
export const BudgetInput = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        category: z.string().trim().max(120).default(''),
        description: z.string().trim().max(500).default(''),
        amount: z.number().min(0).max(1_000_000_000).default(0),
      })
    )
    .max(200)
    .default([]),
  notes: z.string().max(5000).default(''),
})

/** Save edits to a generated GrantForm (manual field answers + narrative). */
export const FormPatch = z.object({
  answers: z
    .array(z.object({ id: z.string(), answer: z.string().max(20000) }))
    .max(500)
    .optional(),
  narrative_draft: z.string().max(100000).optional(),
  loi_draft: z.string().max(50000).optional(),
})

// ---------------------------------------------------------------------------
// Support messaging
// ---------------------------------------------------------------------------

export const SUPPORT_KINDS = ['help', 'recommendation'] as const
export const SUPPORT_STATUSES = ['open', 'answered', 'closed'] as const

/** Open a new support thread (customer side). */
export const SupportThreadInput = z.object({
  kind: z.enum(SUPPORT_KINDS),
  subject: z.string().trim().min(3, 'Add a short subject').max(160),
  body: z.string().trim().min(10, 'Tell us a little more').max(5000),
})
export type SupportThreadInput = z.infer<typeof SupportThreadInput>

/** Reply on an existing thread (either side). */
export const SupportReplyInput = z.object({
  body: z.string().trim().min(1).max(5000),
})

// ---------------------------------------------------------------------------
// Platform admin inputs — only reachable behind requirePlatformAdmin().
// ---------------------------------------------------------------------------

export const AdminOrgPatch = z
  .object({
    plan: z.enum(['free', 'basic', 'pro']).optional(),
    /** Signed cents to add (negative to deduct). Bounded so a typo can't mint $1M. */
    credits_delta_cents: z.number().int().min(-100000).max(100000).optional(),
    /** Required note for the audit log. */
    reason: z.string().trim().min(3).max(300),
  })
  .refine((d) => d.plan !== undefined || d.credits_delta_cents !== undefined, {
    message: 'Nothing to change.',
  })

export const AdminUserPatch = z
  .object({
    platform_admin: z.boolean().optional(),
    role: z.enum(USER_ROLES).optional(),
  })
  .refine((d) => d.platform_admin !== undefined || d.role !== undefined, {
    message: 'Nothing to change.',
  })

export const AdminSupportPatch = z.object({
  status: z.enum(SUPPORT_STATUSES),
})

export const ADMIN_CRON_JOBS = ['funding-stats', 'welcome-emails', 'feedback-emails'] as const
export const AdminCronRun = z.object({
  job: z.enum(ADMIN_CRON_JOBS),
})
