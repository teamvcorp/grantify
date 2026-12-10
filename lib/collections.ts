import { getDb } from './mongodb'
import type {
  Activity,
  AdminAudit,
  Budget,
  SupportMessage,
  SupportThread,
  Grant,
  GrantForm,
  GrantLead,
  LoginCode,
  KnowledgeBaseEntry,
  Org,
  OrgDocument,
  Purpose,
  User,
} from './types'

/**
 * Typed collection accessors. Each returns the named collection typed against
 * its interface from `lib/types.ts`, so queries/inserts are checked at compile
 * time. All are async because they await the singleton Db.
 *
 * SECURITY NOTE: this app is multi-tenant. EVERY query against an org-scoped
 * collection MUST include `org_id` in the filter. These helpers don't enforce
 * that on their own — call sites are responsible. See NOTES.md.
 */

export async function purposes() {
  return (await getDb()).collection<Purpose>('purposes')
}

export async function grants() {
  return (await getDb()).collection<Grant>('grants')
}

/** One-time email codes for sign-in / password reset. Keyed by email, not org. */
export async function loginCodes() {
  return (await getDb()).collection<LoginCode>('login_codes')
}

/** Saved discovery results (grants + funders) per purpose. ORG-SCOPED. */
export async function grantLeads() {
  return (await getDb()).collection<GrantLead>('grant_leads')
}

export async function grantForms() {
  return (await getDb()).collection<GrantForm>('grant_forms')
}

export async function knowledgeBase() {
  return (await getDb()).collection<KnowledgeBaseEntry>('knowledge_base')
}

export async function documents() {
  return (await getDb()).collection<OrgDocument>('documents')
}

export async function orgs() {
  return (await getDb()).collection<Org>('orgs')
}

export async function users() {
  return (await getDb()).collection<User>('users')
}

export async function activities() {
  return (await getDb()).collection<Activity>('activities')
}

export async function budgets() {
  return (await getDb()).collection<Budget>('budgets')
}

export async function supportThreads() {
  return (await getDb()).collection<SupportThread>('support_threads')
}

export async function supportMessages() {
  return (await getDb()).collection<SupportMessage>('support_messages')
}

/**
 * Platform-admin audit log. NOT org-scoped — it is only ever read or written
 * by code behind `requirePlatformAdmin()` (lib/admin.ts).
 */
export async function adminAudit() {
  return (await getDb()).collection<AdminAudit>('admin_audit')
}
