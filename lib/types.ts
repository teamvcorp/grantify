import type { ObjectId } from 'mongodb'

/**
 * TypeScript shapes for every MongoDB collection.
 *
 * These mirror the documents stored in `grant_os`. We use the `mongodb` driver
 * directly (no Mongoose/ODM), so these interfaces are the single source of truth
 * for document shape — collection helpers in `lib/collections.ts` type each
 * collection against the matching interface here.
 *
 * Convention: `_id` is optional on the insert path (Mongo generates it) and
 * present on the read path. We keep it optional to reduce friction on inserts.
 */

export type FunderType = 'federal' | 'foundation' | 'state' | 'corporate' | 'other'

/** How a funder states its deadline. 'annual' = recurring, current cycle closed. */
export type DeadlineKind = 'fixed' | 'rolling' | 'annual' | 'unknown'

/** Discovery confidence tier (see lib/discovery.ts). */
export type DiscoveryTier = 'open' | 'recurring' | 'unconfirmed'

export type GrantStatus =
  | 'discovered'
  | 'reviewing'
  | 'active'
  | 'submitted'
  | 'awarded'
  | 'rejected'
  | 'archived'

/** 6-phase roadmap — see PhaseTracker UI. */
export type GrantPhase = 1 | 2 | 3 | 4 | 5 | 6

export type FieldType = 'text' | 'textarea' | 'select' | 'date' | 'number' | 'file'

export type FieldSource = 'ai' | 'team' | 'kb' | 'empty'

export type DocumentCategory =
  | 'irs_letter'
  | 'financials'
  | 'board_list'
  | 'org_chart'
  | 'narrative'
  | 'budget'
  | 'support_letter'
  // The funder's own guidelines / application spec. Read by generate-form.
  | 'guidelines'
  | 'other'

export type KbCategory =
  | 'mission'
  | 'financials'
  | 'programs'
  | 'outcomes'
  | 'demographics'
  | 'other'

export type UserRole = 'admin' | 'member' | 'viewer'

export type Plan = 'free' | 'basic' | 'pro'

export type ActivityType =
  | 'status_change'
  | 'phase_change'
  | 'note_added'
  | 'doc_uploaded'
  | 'form_generated'
  | 'narrative_drafted'
  | 'submitted'

export interface Purpose {
  _id?: ObjectId
  org_id: ObjectId
  name: string
  description: string
  focus_areas: string[]
  geography: string // "national" | "state:TX" | "city:Austin"
  target_amount: number
  grant_types: string[]
  created_at: Date
  updated_at: Date
}

export interface Grant {
  _id?: ObjectId
  purpose_id: ObjectId
  org_id: ObjectId
  name: string
  funder: string
  funder_type: FunderType
  amount_min: number
  amount_max: number
  status: GrantStatus
  phase: GrantPhase
  deadline_loi: Date | null
  deadline_full: Date | null
  deadline_report: Date | null
  url: string
  requirements_raw: string
  focus_areas: string[]
  notes: string
  discovered_by: 'ai' | 'manual'
  /** Grants.gov opportunity id when discovered via the Grants.gov API. */
  grantsgov_id?: string | null
  // ---- Carried over from AI discovery so nothing verified is lost on import ----
  /** How the funder states the deadline; `deadline_full` is only set for 'fixed'. */
  deadline_kind?: DeadlineKind
  /** Free text from the funder page about when the next round opens. */
  next_cycle?: string | null
  /** Tier at discovery time (open / recurring / unconfirmed). */
  discovery_status?: DiscoveryTier | null
  /** The page the verifier actually read (may differ from the application url). */
  source_url?: string
  /** Who may apply, in the funder's words. Kept separate from requirements_raw. */
  eligibility?: string
  /** 0-100 fit judged against the org's knowledge base at discovery time. */
  fit_score?: number | null
  fit_reasons?: string[]
  /** The lead this grant was imported from, if any. */
  lead_id?: ObjectId | null
  created_at: Date
  updated_at: Date
}

/**
 * A saved discovery result — the "list of potential grants" the user decides
 * on. One per (org, purpose, url). Two kinds share the collection:
 *   grant  — a specific program the verifier opened and tiered
 *   funder — an organization known to run grants, no specific opportunity
 * Leads persist across runs and reloads; Import turns one into a Grant and
 * keeps the link so discovery never re-offers it.
 */
export interface GrantLead {
  _id?: ObjectId
  org_id: ObjectId
  purpose_id: ObjectId
  kind: 'grant' | 'funder'
  /** Dedup key: normalized url (lib/discovery.ts normalizeUrl). */
  url_key: string
  name: string
  funder: string
  funder_type: FunderType
  url: string
  source_url: string
  amount_min: number | null
  amount_max: number | null
  deadline_kind: DeadlineKind
  /** ISO YYYY-MM-DD when deadline_kind is 'fixed'. */
  deadline: string | null
  next_cycle: string | null
  eligibility: string
  focus_areas: string[]
  summary: string
  /** Funder leads: what they fund / when their cycle opens. */
  focus: string
  cycle: string
  tier: DiscoveryTier | null
  tier_note: string
  fit_score: number | null
  fit_reasons: string[]
  concerns: string[]
  state: 'new' | 'imported' | 'dismissed'
  grant_id: ObjectId | null
  found_at: Date
  updated_at: Date
  /** Last time a verifier re-read the page (null for funder leads). */
  verified_at: Date | null
}

export interface GrantFormField {
  id: string // uuid
  question: string
  type: FieldType
  options: string[] // for select
  answer: string
  source: FieldSource
  kb_match_id: ObjectId | null
  required: boolean
  section: string
  word_limit: number | null
  char_limit: number | null
  help_text: string
}

export interface GrantForm {
  _id?: ObjectId
  grant_id: ObjectId
  org_id: ObjectId
  fields: GrantFormField[]
  sections: string[]
  generated_at: Date
  completed_pct: number // 0-100
  last_updated: Date
  narrative_draft: string
  narrative_generated_at: Date | null
  /** AI-drafted Letter of Intent (short cover letter to the funder). */
  loi_draft?: string
  /** Where the field list came from last time it was generated. */
  generated_from?: 'guidelines' | 'requirements'
  /** The guidelines document the fields were built from, if any. */
  source_document_id?: ObjectId | null
  source_document_name?: string
}

export interface KnowledgeBaseEntry {
  _id?: ObjectId
  org_id: ObjectId
  /** Ties the entry to a specific Purpose/project (null = org-wide / general). */
  purpose_id: ObjectId | null
  question: string
  answer: string
  category: KbCategory
  tags: string[]
  embedding_text: string
  times_used: number
  last_used: Date | null
  source_grant_id: ObjectId | null
  created_at: Date
  updated_at: Date
}

export interface OrgDocument {
  _id?: ObjectId
  org_id: ObjectId
  grant_id: ObjectId | null // null = org-wide
  name: string
  category: DocumentCategory
  scope: 'org' | 'grant'
  blob_url: string
  /** Blob pathname — the stable key used to stream/delete a PRIVATE blob. */
  pathname: string
  file_type: string
  version: number
  uploaded_by: ObjectId
  uploaded_at: Date
}

export interface Org {
  _id?: ObjectId
  name: string
  ein: string
  plan: Plan
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  plan_expires_at: Date | null
  /** AI usage credit balance, in cents (billed at 2× raw Anthropic cost). */
  ai_credits_cents?: number
  /** Lifetime AI spend, in cents (for display). */
  ai_spent_cents?: number
  /** Active house instructions fed into every AI grant operation (voice, strategy, positioning). */
  ai_instructions?: string
  /** Org logo as a data URI, shown on exported/emailed documents. */
  logo_url?: string
  /** Admin opted this org out of the monthly feedback email (Settings → Organization). */
  feedback_emails_opt_out?: boolean
  /** When the monthly feedback email was last sent to this org's admins (cron idempotency). */
  feedback_email_last_sent_at?: Date | null
  created_at: Date
}

export type LoginCodePurpose = 'login' | 'reset'

/**
 * A one-time emailed code (see lib/login-code.ts). The code itself is never
 * stored — only its HMAC. A TTL index on `expires_at` removes stale rows.
 */
export interface LoginCode {
  _id?: ObjectId
  email: string
  purpose: LoginCodePurpose
  code_hash: string
  attempts: number
  expires_at: Date
  consumed_at: Date | null
  created_at: Date
  ip: string
}

export interface User {
  _id?: ObjectId
  org_id: ObjectId
  email: string
  name: string
  role: UserRole
  /** bcrypt/scrypt hash — never store plaintext. Optional for OAuth-only users. */
  password_hash?: string | null
  avatar_url: string | null
  created_at: Date
  last_login: Date | null
  /**
   * Set once the rollout welcome email has been delivered (see
   * /api/cron/welcome-emails). Missing/null = not yet sent. Users created
   * before this field existed read as null, so the cron picks them up too.
   */
  welcome_email_sent_at?: Date | null
  /**
   * Short-lived claim so two overlapping cron runs can't both send to the
   * same user. Cleared on failure; ignored once it is older than the claim TTL.
   */
  welcome_email_claimed_at?: Date | null
  /**
   * PLATFORM operator flag — deliberately separate from `role`.
   * `role` is what a person may do INSIDE their own org (admin/member/viewer).
   * `platform_admin` is whether they may operate Grantify itself (/admin).
   * Never settable from any customer-facing form or API: only
   * `scripts/grant-platform-admin.ts` and the admin Users page write it.
   */
  platform_admin?: boolean
}

// ---------------------------------------------------------------------------
// Support messaging (customer ↔ platform operators)
// ---------------------------------------------------------------------------

export type SupportKind = 'help' | 'recommendation'
export type SupportStatus = 'open' | 'answered' | 'closed'
export type SupportAuthor = 'user' | 'admin'

/** One conversation. Org-scoped: customers only ever see their own org's threads. */
export interface SupportThread {
  _id?: ObjectId
  org_id: ObjectId
  /** User who opened it (teammates in the same org can read and reply). */
  user_id: ObjectId
  kind: SupportKind
  subject: string
  status: SupportStatus
  /** Count of messages, kept in sync for list views. */
  message_count: number
  created_at: Date
  updated_at: Date
  /** Last message time, for inbox ordering. */
  last_message_at: Date
  /** Who sent the last message — drives "needs reply" in the admin inbox. */
  last_author: SupportAuthor
}

export interface SupportMessage {
  _id?: ObjectId
  thread_id: ObjectId
  /** Denormalized so a message can never be read outside its org. */
  org_id: ObjectId
  author: SupportAuthor
  author_id: ObjectId
  author_name: string
  body: string
  created_at: Date
}

// ---------------------------------------------------------------------------
// Platform admin audit log — every admin mutation lands here.
// ---------------------------------------------------------------------------

export type AdminAuditAction =
  | 'org.plan_set'
  | 'org.credits_adjust'
  | 'user.platform_admin_set'
  | 'user.role_set'
  | 'support.reply'
  | 'support.status_set'
  | 'cron.run'

export interface AdminAudit {
  _id?: ObjectId
  actor_id: ObjectId
  actor_email: string
  action: AdminAuditAction
  /** Collection + id of the thing changed, when there is one. */
  target?: { collection: string; id: string }
  /** Small, human-readable detail (old → new). Never secrets. */
  detail: string
  created_at: Date
}

export interface Activity {
  _id?: ObjectId
  grant_id: ObjectId
  org_id: ObjectId
  user_id: ObjectId
  type: ActivityType
  detail: string
  created_at: Date
}

export interface BudgetLineItem {
  id: string // uuid
  category: string
  description: string
  amount: number
}

/** One budget per grant (line items + a notes block). */
export interface Budget {
  _id?: ObjectId
  org_id: ObjectId
  grant_id: ObjectId
  items: BudgetLineItem[]
  notes: string
  created_at: Date
  updated_at: Date
}
