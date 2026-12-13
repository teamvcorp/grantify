# Grantify CODEMAP

Written 2026-11-01 from a full read of every source file, NOTES.md and docs/. **Start every task here**,
then go to NOTES.md (the "why" behind each decision, with measured evidence) only for the area you touch.
Keep this file current when you add a helper, route or fix a finding.

Public brand **Grantify** (getgrantify.com); internal/app name **Grant OS** (package `grant-os`, DB `grant_os`,
sidebar + email copy). A project of The VA Corp — see the sister-apps list in `edyns/SISTER-APPS.md`.

## Stack

- Next.js **16.2.9** (App Router; `middleware` is renamed **`proxy.ts`**; route `params` is a Promise), React 19.2,
  TypeScript strict, Tailwind v4 (CSS-first, tokens in `app/globals.css`, warm stone + emerald).
  AGENTS.md: read `node_modules/next/dist/docs/` before using a Next API you're unsure of.
- MongoDB driver 7 directly (no ODM) · NextAuth v5 beta (JWT, Credentials + optional Google) · `@anthropic-ai/sdk` 0.106
  · Stripe 22 · Resend 6 · Vercel Blob (PRIVATE store) · zod 4 · shadcn/base-ui (`components/ui`) + licensed Catalyst
  (`components/catalyst`; raw kit `catalyst-ui-kit/` is gitignored — never redistribute).
- Deploy: Vercel **Pro** (AI routes rely on `maxDuration` 120–300s; Hobby clamps to 60s). Cron in `vercel.json`
  (monthly `/api/cron/funding-stats`). Push to `main` deploys.
- No tests. Verify with `npx tsc --noEmit`, `npm run lint`, `npm run build`. `npm run indexes` (prod-safe, MONGODB_URI only) · `npm run seed` (DEV bootstrap: org+admin+sample data; reads `.env.local`).
- `.env.local` holds live secrets — never print values. Keys: MONGODB_URI, ANTHROPIC_API_KEY (+ optional
  ANTHROPIC_MODEL / ANTHROPIC_MODEL_<TASK>), AUTH_SECRET, AUTH_GOOGLE_*, BLOB_*, SEED_*, STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, RESEND_API_KEY, RESEND_FROM (fyht4.com domain),
  BASIC_GRANTS_PLAN, PRO_GRANTS_PLAN, TOKEN_REUP_PLAN, CRON_SECRET, optional SUPPORT_EMAIL (welcome email contact; falls back
  to the RESEND_FROM address) and APP_URL (links in cron-sent mail; default https://www.getgrantify.com). `.env.example` was
  removed (NOTES.md still mentions it).

## Where the notes are

| File | Use it for |
|---|---|
| `NOTES.md` | Build log, conventions, every bug post-mortem. Sections are dated; later sections override earlier ones (e.g. "adaptive thinking" / `web_search_20260209` lines near the top are stale). |
| `docs/grants-gov-api.md` | Grants.gov Search2 — **read QUERY SEMANTICS before touching a query** (commas → 0 hits, bare words OR, quotes narrow, no relevance sort). |
| `docs/anthropic-web-tools.md` | Why BASIC web tool variants (dynamic = 40x slower), pause_turn + `container` resume, cost accounting, model thinking rules. |
| `docs/stripe-setup.md` | Products, webhook events, go-live checklist. |
| `docs/catalyst.md` | Catalyst license + adoption rules. |
| `README.md` | Boilerplate, ignore. |

## Auth & tenancy model

- `proxy.ts` redirects unauthenticated users from `/dashboard /purposes /grants /knowledge-base /documents /settings`;
  matcher **excludes `/api`** — every API route calls `auth()` and returns 401 itself.
- Session (JWT) carries `id`, `org_id`, `role` (`types/next-auth.d.ts`). Set only at sign-in (`lib/auth.ts` jwt callback);
  never re-checked against the DB (see finding F3).
- **Every org-scoped query filters by `org_id` from the session** — `lib/collections.ts` does NOT enforce it.
- Admin-only server checks exist on: `/api/org` PATCH, `/api/team*`, `/api/billing/checkout|credits|portal`.
  **Nothing else checks role** (viewer can mutate/spend — F4).
- Login throttling lives in `authorize()` (not the server action): Mongo fixed-window, failures only, per-IP 20 + per
  email+IP 10 / 15 min, fails OPEN. Register: honeypot `company_website` + HMAC timing token (`lib/form-token.ts`)
  + IP 3/h 10/day + disposable-email block. `/register` MUST stay `force-dynamic`.
- Public surfaces: `/`, `/login`, `/register`, `/reset`, `/api/auth/*`, `/api/billing/webhook` (Stripe signature),
  `/api/cron/funding-stats` (Bearer CRON_SECRET — open if unset).
- **One-time email codes (2026-12-10, `lib/login-code.ts`)**: `POST /api/auth/code {email, purpose:'login'|'reset'}`
  emails a 6-digit code (HMAC-SHA256 with AUTH_SECRET at rest; 10-min TTL; 5 attempts; one live code per
  email+purpose; 5/email/h + 20/IP/h; SAME response for unknown email / throttled). Credentials provider accepts
  `{email, code}` as an alternative to `{email, password}` (`consumeCode`, atomic attempt count). `POST /api/auth/reset
  {email, code, password}` sets a new password. UI: /login "Email me a code instead" + "Forgot password?" → /reset.
  Template `lib/login-code-email.ts`. Indexes: `login_codes` email+purpose, TTL on expires_at.

## Platform admin vs org admin (added 2026-12-10)

Two SEPARATE fields on `users`, never conflated:
- `role` (`admin|member|viewer`) = what you may do inside YOUR org. Unchanged; all existing `role === 'admin'` checks still apply.
- `platform_admin: boolean` = you operate Grantify itself. Not settable from any customer form/API. Set only by
  `npm run admin:grant -- <email> [--revoke]`, the admin Users page (`/api/admin/users/[id]`, can't revoke self), or the
  one-time `PLATFORM_ADMIN_EMAILS` bootstrap in `authorize()` (grants only, never revokes). Carried on the JWT and
  re-read every 60s with `role`.
- Gates: `lib/admin.ts` `requirePlatformAdmin()` on every `/api/admin/*` route (401 unauthenticated / 403 otherwise);
  `app/(app)/admin/layout.tsx` redirects non-admins server-side; the sidebar link is cosmetic. `/admin` and `/support`
  are in `proxy.ts` PROTECTED and `robots.ts` disallow.
- **Tenancy exception:** code behind `requirePlatformAdmin()` is the ONLY code allowed to query without `org_id`.
  Every admin mutation writes `admin_audit` via `logAdminAction`.
- Pages: `/admin` overview · `/admin/orgs` (+ `[id]`: plan override, credit ± with required reason, member roles)
  · `/admin/users` (platform-admin grant/revoke) · `/admin/support` inbox · `/admin/system` (config presence, Run-now for
  crons by calling the route handlers directly with the Bearer secret, audit log).

## Support messaging (added 2026-12-10)

`support_threads` + `support_messages` (both org-scoped; messages denormalize `org_id`). Customer side `/support`
(`components/support/support-center.tsx`) → `/api/support` (GET list + `can_open`, POST new; paid plans only via
`lib/plan.ts` `SUPPORT_PLANS`/`canOpenSupport`; 20 new/day/org) and `/api/support/[id]` (GET, POST reply; 60/h/org).
Threads are loaded with `{_id, org_id}` so foreign ids 404. Admin side `/api/admin/support` (+`[id]` GET/POST reply/PATCH
status). `lib/support.ts`: `appendMessage` (user reply → open, admin reply → answered), `notifyNewCustomerMessage`
(→ SUPPORT_EMAIL), `notifyCustomerOfReply`, all escaped + best-effort. Bodies render as text only.

## lib/ reuse map — check here before writing a helper

| Module | What to reuse |
|---|---|
| `mongodb.ts` | `getDb()`/`getClient()` lazy singleton (build-safe; never read env at import). |
| `collections.ts` | Typed accessors: purposes, grants, grantForms, knowledgeBase, documents, orgs, users, activities, budgets. |
| `types.ts` | Single source of truth for document shapes. `schemas.ts` = zod inputs (PurposeInput, GrantInput/GrantPatch, KbInput, OrgUpdate, RegisterInput, MemberInput/Patch, BudgetInput, FormPatch, enums). |
| `anthropic.ts` | `getAnthropic()`, **`requestBaseFor(task)`** (model+thinking+effort — never hand-write `thinking`), `modelFor`, `WEB_SEARCH_TOOL`/`WEB_FETCH_TOOL` (basic variants), `textFromMessage`, `parseJsonFromText`. Task→model: Opus 5.5 for narrative/loi/polish/purpose-assist/portfolio; Sonnet 5.5 for the rest. |
| `credits.ts` | `hasCredits`, `chargeUsage(orgId, base.model, usage)` after **every** Claude call incl. each pause_turn resume, `addCredits`, PRICES (any new model needs a row). 2× margin, $5 starter. |
| `org-ai.ts` | `getActiveInstructions`, `getCompanyContext(orgId, limit, purposeId?)` (pass the grant's purpose_id in grant-scoped routes — drops other projects' non-mission entries), **`getScopedKb`** (KB labelled project/org/other), `getOrgMission`, `instructionsBlock()`, `PLAIN_TEXT_RULE` (append to prose prompts). |
| `discovery.ts` | Candidate/DiscoveredGrant/FunderLead schemas, `qualifyOne` (tiers open/recurring/unconfirmed; hard-drops only dead/dup/non-http), **`isFetchableUrl` (SSRF guard — use before ANY server fetch of a user/AI URL)**, `isLive`, `loadExistingKeys`, `loadOrgContext`, `normalizeUrl`, `nameKey`. |
| `grantsgov.ts` | `searchGrantsGov` (throws on commas), `buildFederalQueryFromPurpose` (+ fallback ladder, no single-word rung), `countFederalMatches`, `countFederalForPurpose`, `relevanceScore`, `fetchGrantsGovOpportunity`, `parseGrantsGovDate`, `grantsGovUrl`. Client-safe code lists: `grantsgov-codes.ts`. |
| `forms.ts` | `completedPct`, `formToClient` (+ `generated_from`, `source_document_name`). |
| `leads.ts` | Saved discovery results (`grant_leads`): `upsertGrantLead`, `upsertFunderLead` (never downgrades a grant lead, never touches state), `loadLeadKeys`, `sortLeads` (open→recurring→unconfirmed, fit desc), `leadToClient`. Always pass org_id. |
| `purposes.ts` | **`resolveOwnedPurposeId(orgId, raw)`** — the ONE ownership check for any client-supplied purpose id (kb POST/PATCH, grants PATCH `purpose_id`); `''`/null → org-wide, foreign/malformed → `{ok:false}` → 400 `UNKNOWN_PURPOSE_MESSAGE`. |
| `grant-import.ts` | **`insertGrant`** — the ONE way a grant is created (POST /api/grants and lead import both call it); `composeRequirements` (eligibility+summary+focus → requirements_raw when none given); `grantToClient`. |
| `guidelines.ts` | Funder guidelines document → Claude `document` block: `findGuidelinesDoc(orgId, grantId, documentId?)` (loads with org+grant), `guidelinesBlock(doc)` (reads the PRIVATE blob; PDF base64 or text; 20 MB cap; `GuidelinesError` carries an HTTP status), `GUIDELINES_DATA_RULE` (prompt-injection guard — include in every prompt that attaches the doc). Reference: docs/anthropic-pdf-input.md. |
| `kb-promote.ts` | `promoteFormToKb` (manual route + auto on status→submitted). |
| `grant-render.ts` | `renderGrantHtml` for email. |
| `html.ts` (client-safe) | **`escapeHtml`** (attribute-safe — use for ANY string-built HTML: print window, emails), **`isSafeImageDataUri`** + `LOGO_MIME_TYPES` (raster only, no SVG). |
| `form-store.ts` | **`updateFieldAnswers(grantId, orgId, updates, {preserveTeamAnswers})`** — atomic per-field writes via arrayFilters. Never `$set` the whole `fields` array (it clobbers concurrent edits). |
| `indexes.ts` | `ensureIndexes(log?)` — the ONE list of Mongo indexes; `npm run indexes` (needs only MONGODB_URI) for prod, seed calls it too. |
| `email.ts` | `emailConfigured`, `sendEmail({to,subject,html,replyTo,attachments})` (throws on Resend error). |
| `welcome-email.ts` | `renderWelcomeEmail({name,orgName,appUrl,supportEmail})` → `{subject,html,text}`, pure; `WHATS_NEW` list to edit per release. |
| `stripe.ts` / `plan.ts` | `getStripe`, `billingConfigured`, `priceIdFor`, `planFromPriceId`, `tokenReupPriceId`; `PLANS`, `memberLimit` (free 2 / basic 10 / pro ∞). |
| `rate-limit.ts` | `checkRateLimit`, `peekRateLimit`, `resetRateLimit`, `getClientIp`, `isDisposableEmail`. |
| `password.ts` | scrypt `hashPassword`/`verifyPassword` (self-describing hash). |
| `activity.ts` | `logActivity` (best-effort, swallows errors). |
| `funding-stats.ts` | Landing hero stats + defaults (global, not org-scoped). |
| `ui.ts` (client-safe) | `readApiJson`, `STREAM_DONE`, `funderColor`/`statusColor`/`sourceColor`. **`STREAM_DONE` contains NUL bytes** — grep treats the file as binary (use `grep -a`); don't retype the constant. |

## Routes (app/api) — one line each

AI (all: auth → org-scoped load → `hasCredits` 402 → `requestBaseFor` → `chargeUsage`):
`ai/discover` (phase 1, web_search, up to 10 candidates; SAVES the funder directory as leads; skips URLs already leads) ·
`ai/discover/verify` (phase 2, ONE candidate, web_fetch, `qualifyOne`, fit_score/reasons/concerns; SAVES a grant lead, or a
funder lead when the page can't be confirmed) · `ai/generate-form` (reads the grant's `guidelines` document as a native PDF
block when one is on file — `document_id` / `use_guidelines:false` to override — and also extracts `requirements_raw` from it;
else builds from requirements text) · `ai/match-kb` · `ai/draft-narrative` (STREAMS, `STREAM_DONE`,
`continue_from`) · `ai/draft-loi` · `ai/polish-field` · `ai/funding-summary` (guidelines doc if present, Grants.gov detail for federal, no web) ·
`ai/grant-refresh` (web_fetch the grant's URL, updates only funder facts incl. deadline_kind/next_cycle/eligibility) · `ai/purpose-assist` (draft one purpose +
federal hit counts) · `ai/purpose-portfolio` (GET mission on file; POST mission → ranked proposals; saves typed mission to KB).

Data: `leads` (GET per purpose, sorted) · `leads/[id]` (PATCH dismiss/restore, DELETE) · `leads/[id]/import` (lead → grant via
`insertGrant`, carries tier/deadline kind/next cycle/eligibility/fit; funder lead → placeholder grant; client then auto-runs
grant-refresh) · `grants` (GET/POST import via `insertGrant`, dedupes grantsgov_id) · `grants/[id]` (GET/PATCH/DELETE; status→submitted promotes KB)
· `grants/[id]/{form,budget,activity,email,promote-kb}` · `grants/search` (Grants.gov, purpose-derived, relaxation ladder,
`low_confidence`) · `purposes`, `purposes/[id]` (DELETE 409 if grants linked) · `kb`, `kb/[id]` · `documents` (multipart,
25 MB, blob path `<orgId>/<uuid>-<name>`), `documents/[id]` (GET streams private blob, DELETE) · `org` · `team`, `team/[id]`
· `billing/{checkout,credits,portal,webhook}` · `cron/funding-stats` · `cron/feedback-emails` (monthly, 1st 15:00 UTC; `lib/feedback-email.ts` to each org’s ADMINS; org claimed via `feedback_email_last_sent_at`, 25-day min gap, 7-day new-org grace, honours `feedback_emails_opt_out` from Settings; fails closed without CRON_SECRET)
· `cron/welcome-emails` (daily 14:00 UTC; sends `lib/welcome-email.ts`
once per user, tracked by `users.welcome_email_sent_at`; atomic claim + 15-min TTL so overlapping runs can't double-send;
**fails closed** without CRON_SECRET; `SUPPORT_EMAIL`/`APP_URL` optional; preview with `npm run email:preview -- out.html`)
· `auth/[...nextauth]` · `auth/code` (public: email a one-time code) · `auth/reset` (public: code + new password).

## Pages & components

- `/` landing (server, revalidate 3600, JSON-LD, `FundingHero`) · `/login` (client, `useActionState`) · `/register`
  (server force-dynamic → `RegisterForm`) · `(app)/layout` = Sidebar only (no auth check; proxy does it).
- `/dashboard` server force-dynamic, reads Mongo directly, admin sees `BuyCredits`.
- `/grants` client page: `GrantPipeline` + `GrantSearch` (federal search + AI discovery runner; bumps a version to refresh)
  which renders `LeadsList` (keyed by purpose; filters To review/Open/Annual/Needs checking/Funders/Imported/Dismissed;
  Import → `/api/leads/[id]/import` then auto `grant-refresh`; Re-check → verify route; Dismiss/Restore). `/grants/[id]` →
  `GrantWorkspace` (form/KB match/narrative stream/LOI/polish/email/PDF print + `BudgetPanel`, `GrantDocumentsPanel`,
  `ActivityPanel`; header shows discovery tier/fit/next cycle; ONE "Funder guidelines & what they fund" card holds the three
  sources — Read funder page, Summarize, Upload guidelines PDF — and Generate form says "from guidelines" when a doc is on file).
- `/purposes` → `PurposesManager` (+ AI assist on create only) + `PurposePortfolio`. `/knowledge-base` → `KbManager`.
  `/documents` → `DocumentsManager`. `/settings` → `SettingsManager` (org, logo, AI instructions, team, billing).

## UI conventions (match these)

- Fetch-on-mount: `useEffect(() => { void (async () => { await load() })() }, [])` (React Compiler lint rule).
- Prefer `readApiJson(res, label)` for API calls (tolerates non-JSON 504 pages). Long AI calls: AbortController 90s.
- Catalyst `Select`/`Badge`/`Input`/`Button` on new surfaces; shadcn `Button` kept for icon buttons (`IconButton`).
  Badge colors via `lib/ui.ts`. No toasts in use (sonner installed but unused) — inline error state + confirm().
- AI prose must be plain text (`PLAIN_TEXT_RULE`). Never show raw upstream errors (see D2).
- **Workspace autosave** (`grant-workspace.tsx`): edits are `stage(key, run)`d and `commit(key)`ed on blur (dropdowns/dates immediately); one serial queue; failures stay pending + Retry pill; `saveFirst()` before any action that reads the saved form server-side. No Save buttons — don't add them back. `/api/grants/[id]/form` PATCH returns `completed_pct`; don't reload the whole form after a save (it overwrites in-progress typing).
- **KB matching is purpose-aligned**: match-kb labels entries THIS PROJECT / ORG-WIDE / OTHER PROJECT and never overwrites `source:'team'` answers (also enforced at write time).
- **KB is organized by project (2026-12-13)**: `KbManager` groups entries Organization-wide → one section per purpose (+ "Deleted project" for orphans), with a Show filter; "Add here" pre-fills the project. The grant workspace has a **Project** select in the header (PATCH `purpose_id`, saved at once, activity logged) and the Match button names the project it will read. `GrantPipeline` cards carry a violet project badge. The grant's `purpose_id` is the ONLY path from a grant to its KB slice — never add a second "which KB" field.

## Duplication backlog (extract before adding another copy)

- **D1 Route boilerplate** — auth→401, `req.json()`→400, zod + `ObjectId.isValid`, `hasCredits`→402 in every AI route;
  6 near-identical scope helpers (`orgFilter`, `scopeFor`, `scoped`, `orgScope`, `adminScope`). Candidate: `lib/api.ts`
  (`requireSession({admin?})`, `parseBody(schema)`, `creditGate`).
- **D2 Upstream-error sanitizing** (`/^\d{3}\s*[{[]/`) copied in discover, verify, grant-refresh, purpose-assist,
  purpose-portfolio; MISSING in draft-loi, funding-summary, generate-form, match-kb, polish-field, billing/*, documents,
  grants/search, email (they echo `err.message`). Extract `safeErrorMessage(err, fallback)`.
- **D3 pause_turn resume loop** ×3 (discover, verify, grant-refresh; refresh lacks the exhausted-loop check).
  Extract `runWithServerTools(client, params, orgId, model, maxTurns)`.
- **D4 KB insert shape** ×3 (kb POST, kb-promote, purpose-portfolio mission save).
- **D5 Instructions+company** loaded sequentially in loi/narrative/polish — `loadOrgContext` already does it in parallel.
- **D6 Client**: (escapers now unified in `lib/html.ts`; workspace save functions replaced by autosave) hand-rolled text→JSON readers (grant-search `readJson`, workspace refresh, purposes-manager,
  purpose-portfolio) and `res.json().catch(()=>({}))` ×6 → use `readApiJson`. `formatDate` ×4, money formatters ×4
  (behave differently), 90s AbortController ×2 in workspace, grant reload block ×2 in workspace;
  documents-manager ≈ grant-documents-panel.
- **D7** `grant-render.ts` defines `H()` but inlines the same heading style 3 more times.

## Open findings (2026-11-01 read-through; verify before fixing)

**Fixed 2026-11-01:** F1 (strict logo check in `OrgUpdate` + render-time in print/email, `lib/html.ts`), F2 (inline only pdf/png/jpeg/gif/webp, else attachment + nosniff), F3 (jwt callback re-reads the user every 60s; deleted user → signed out; fails open on DB error), F6 (welcome email escaped), F13 (autosave). Details kept below for history.

High (F1–F3 FIXED)
- **F1 Stored XSS via org logo in print window** — `grant-workspace.tsx:301-302` interpolates `logoUrl` into
  `src="..."` unescaped; only check is `startsWith('data:image/')` (also the only check in `OrgUpdate.logo_url`,
  `lib/schemas.ts`). `data:image/png" onerror="...` passes; `window.open('')` shares the app origin. Same raw
  interpolation in `lib/grant-render.ts` (email). Fix: strict regex `^data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$`
  server-side, escape attributes client-side.
- **F2 Stored XSS via uploaded documents** — `documents/[id]` GET serves the uploader-supplied `file.type` with
  `Content-Disposition: inline` from the app origin; an `.html`/`.svg` upload executes for any teammate who opens it.
  Fix: allow-list inline types (pdf, png, jpeg, gif, webp), force `attachment` otherwise, add `X-Content-Type-Options: nosniff`
  (+ consider a CSP sandbox header).
- **F3 Sessions never revalidated** — removing a member or changing role in `/api/team/[id]` has no effect until the
  JWT expires (NextAuth default 30 days); the jwt callback never re-reads the user. Fix: re-check user/role in the jwt
  callback (cheap periodic lookup) or shorten `session.maxAge`.

Medium
- **F4 `viewer` role unenforced server-side** — every data/AI/email/document route lets viewers mutate and spend credits.
- **F5 Webhook not idempotent** — `checkout.session.completed` credits top-up runs on every Stripe redelivery
  (no `event.id` dedupe); also doesn't check `payment_status === 'paid'`. Store processed event ids (unique index).
- **F6 (FIXED)** Welcome email HTML injection** — `api/team/route.ts` interpolates `parsed.data.name` and `email` into HTML unescaped.

Low
- F7 Upstream error bodies echoed to clients (see D2).
- F8 Grant `url` accepts any string (GrantInput/GrantPatch); rendered as `href` in pipeline:128 and workspace:697,
  and AI URLs in grant-search :536/:658/:766. React 19 blocks `javascript:` hrefs, but validate `^https?://` server-side.
- F9 `documents` POST trusts `grant_id` without checking it belongs to the org (data stays org-scoped; activity log gets a foreign id).
- F10 Credits are a `> 0` pre-check only; parallel calls can drive the balance negative. No per-user rate limit on AI routes.
- F11 Cron is public if `CRON_SECRET` is unset; `form-token` falls back to a constant secret if `AUTH_SECRET` is unset.
- F12 Register discloses "email already exists" (rate-limited 3/h/IP). `robots.ts` doesn't disallow `/register` (harmless).
- F13 (FIXED by autosave) Workspace `saveFields`/`saveNarrative`/`saveLoi` ignore failed responses (`grant-workspace.tsx:234, 575, 616`) — silent data loss.
- F14 Passwords typed into a visible text field / `prompt()` in settings (`settings-manager.tsx:497, 216`).
- F15 Seed logs the whole error object on failure (may include Mongo host).

## Deferred roadmap (from NOTES.md)

Email verification + self-serve password reset/invite (Resend ready) · Turnstile if abuse appears · Atlas Vector Search
for KB (`embedding_text` reserved) · Stripe live E2E + `STRIPE_WEBHOOK_SECRET` · PDF attachment on email · prompt
re-tuning for 5.5 models (`[TUNE]`).
