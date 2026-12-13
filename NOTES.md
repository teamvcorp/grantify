# Grant OS — build notes & conventions

Working reference for decisions made during the build. Keep this current so future
work doesn't re-derive context. (See also `docs/` for saved third-party API specs.)

## Stack reality (vs spec)

The spec said Next.js 14; `create-next-app@latest` installed:

- **Next.js 16**, **React 19**, **Tailwind v4** (CSS-first config — no `tailwind.config.js`)
- **shadcn/ui** (new-york style), components under `components/ui/`
- **TypeScript strict** (default from scaffold)
- MongoDB **direct driver** (no Mongoose), `@anthropic-ai/sdk`, `next-auth@beta` (v5),
  `@vercel/blob`, `zod`, `lucide-react`, `date-fns`

App Router code is compatible; Next 16 is what Vercel ships today. If a dependency
forces a downgrade, pin Next 15 via `create-next-app@15` and re-scaffold.

## Build-safety contract (CRITICAL for Vercel)

The first version is pushed to GitHub and built on Vercel **before** secrets are added.
Therefore **no module may throw at import time when an env var is missing.**

- `lib/mongodb.ts` — client built lazily inside `getDb()`/`getClient()`; throws only at
  call time if `MONGODB_URI` is missing. Dev caches the promise on `globalThis`.
- `lib/anthropic.ts` — client built lazily inside `getAnthropic()`; throws only at call
  time if `ANTHROPIC_API_KEY` is missing. **Server-only** — never import in a client component.
- `lib/grantsgov.ts` — public API, no key, no top-level network calls.

If you add a page/route that reads the DB at render time, it must be **dynamic**
(not statically prerendered) or the build will try to connect. Prefer route handlers
or `export const dynamic = 'force-dynamic'` on DB-backed pages.

## Conventions

- **Multi-tenancy:** every org-scoped query MUST filter by `org_id`. `lib/collections.ts`
  gives typed accessors but does NOT enforce the filter — call sites are responsible.
- **Model:** `GRANT_OS_MODEL` in `lib/anthropic.ts` (default **`claude-sonnet-5`**, overridable
  via `ANTHROPIC_MODEL`). Any model set here MUST have a price row in `lib/credits.ts`.
  See "Model pin → Sonnet 5" below before switching to Opus 5.
- **Anthropic API:** adaptive thinking (`{type:"adaptive"}`), **stream** long narrative output,
  web search tool `web_search_20260209`. No `budget_tokens`, no `temperature`/`top_p`/`top_k`,
  no assistant prefill on Sonnet 5.
- **Secrets:** real values only in `.env.local` (gitignored). `.env.example` is the committed
  template (allow-listed in `.gitignore` via `!.env.example`).
- **Collection types:** `lib/types.ts` is the single source of truth for document shape.

## Grants.gov integration

- Client: `lib/grantsgov.ts` (Search2 + fetchOpportunity, no key). API ref: `docs/grants-gov-api.md`.
- Route: `POST /api/grants/search` — **auth required**, derives the query from `purpose_id`
  (org-scoped read; still writes nothing). UI: `components/grants/grant-search.tsx`.
  Client-safe code lists live in `lib/grantsgov-codes.ts`. **Read `docs/grants-gov-api.md`
  → QUERY SEMANTICS before touching a query — commas silently return zero results.**
- This is an upgrade over the spec's "let Claude web-search for grants" — authoritative
  federal data. Claude discovery can complement it for foundation/state/corporate grants.

## Auth & sessions (done)

- `lib/auth.ts` — NextAuth v5: Credentials (email/password via DB) + Google (only when
  `AUTH_GOOGLE_*` set). JWT sessions; `jwt`/`session` callbacks put `id`/`org_id`/`role`
  on `session.user` (typed in `types/next-auth.d.ts`). Build-safe (no import-time throw).
- `lib/password.ts` — scrypt (Node built-in, no dep). Self-describing hash `scrypt$N$r$p$salt$hash`;
  `verifyPassword` is constant-time and never throws. Used by auth + seed.
- `app/api/auth/[...nextauth]/route.ts` exports the NextAuth handlers.
- `proxy.ts` (Next 16's renamed `middleware`) guards the app/(app) routes, redirects to `/login`.
  API routes are excluded from the matcher — they call `auth()` and return 401 themselves.
- `app/login` — minimal Credentials sign-in (server action + `useActionState`). Sidebar has sign-out.
- **Grant search pagination**: `components/grants/grant-search.tsx` federal search now sends
  `startRecordNum = page * ROWS` (ROWS=25, 0-based) and renders Prev/Next + "Page X of N" using the
  API's `hitCount`. Previously it only ever requested the first 25 with no controls (the reported
  bug). Grants.gov `startRecordNum` is a 0-based offset; verified live that offsets 0/25/50 return
  distinct pages. `submittedKeyword` pins the query so paging doesn't drift if the input is edited.

- `app/register` — **public self-serve signup** (server action + `useActionState`). Creates a new
  **Org** (plan `free`) + its first user as `admin`, then `signIn('credentials', {redirectTo:'/dashboard'})`.
  Security: scrypt hash; ensures the unique `email` index before insert (race-safe); rolls back the
  org if the user insert hits a duplicate-key; hidden **honeypot** (`company_website`) rejects bots;
  generic errors (email-exists is the only disclosure). `RegisterInput` in schemas.ts. proxy.ts
  redirects logged-in users away from `/register`; landing "Get started"/"Claim your share" →
  `/register`. TODO: IP rate limiting (no infra yet). Team members still come via Settings invite.

## Seed (done)

`scripts/seed.ts`, run via `npm run seed` (= `tsx --env-file=.env.local scripts/seed.ts`).
Idempotent: ensures indexes (unique `users.email`, org-scoped on the rest), upserts the org
(`SEED_ORG_NAME`) + admin (`SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`), and seeds one example
Purpose + 2 grants + 2 KB entries only if the org has no purposes yet. Needs `tsx` (devDep) —
`node --experimental-strip-types` can't resolve the extensionless `lib/` imports.

## AI discovery (done — first AI route)

- `POST /api/ai/discover` ({purpose_id}) — org-scoped Purpose load, then Claude with **web_search +
  web_fetch** (`GRANT_OS_MODEL`, `thinking:{type:'disabled'}`, `pause_turn` resume loop guard<8,
  `maxDuration = 300`, JSON via `parseJsonFromText`). Finds foundation/state/corporate/**other**
  grants (complements federal Grants.gov). See "Qualified non-federal discovery" below.
- `GET /api/purposes` — list org purposes for the discovery dropdown.

### Qualified non-federal discovery (make AI results match the federal detail bar)

Goal: non-federal results must reach the same detail a federal Grants.gov record guarantees, and
**anything that can't is excluded, not shown** (user constraint). Three changes vs the original:
1. **Org context in the prompt** — `getActiveInstructions` + `getCompanyContext` + org name/EIN
   (`lib/org-ai.ts`) so the model judges *eligibility* for THIS org (previously discovery saw only
   the abstract Purpose — the other 5 AI routes already used org context).
2. **Verify by fetch** — the prompt runs search → then `web_fetch` each candidate's real page to
   confirm funder, deadline, eligibility. Returns `source_url` (page it opened), `deadline_kind`
   ('fixed'|'rolling'), and required `eligibility`. `url` is `z.string().url()`.
3. **Server-side `qualify()` gate** (runs after the Zod parse) EXCLUDES anything that fails the
   contract: url must be http(s) **and pass a liveness check** (`isLive()`: GET, 5s timeout, follow
   redirects; drop only DNS-fail / 404 / 410 — bot-blocked 401/403/405/429 kept); `deadline_kind`
   'fixed' → valid, non-past ISO date, 'rolling' → date null & explicit; `eligibility` non-empty;
   dedup by normalized url + `funder|name` within the batch AND against already-imported grants.
   Response adds `excluded_count`. Cap `MAX_CANDIDATES = 6`.
Client (`grant-search.tsx`): Verified + Rolling badges, eligibility line, "N verified — M excluded".
Import maps `eligibility → requirements_raw` (real requirements feed the form/narrative), and only a
'fixed' deadline maps to `deadline_full`. `'other'` added to `FUNDER_TYPES`/`FunderType`. Web-tool
type strings + pattern saved in `docs/anthropic-web-tools.md`. NOTE: line 40-41's "adaptive thinking"
/ old `maxDuration=60` referred to the pre-verification version — discovery now disables thinking and
uses 300s (still Vercel-Pro-dependent; Hobby's 60s clamp will time out).
- UI: `components/grants/grant-search.tsx` now has a Purpose picker + "Discover with AI" section
  alongside the federal results.

## Purposes CRUD (done)

- `lib/schemas.ts` — `PurposeInput` zod schema + `FUNDER_TYPES`, shared by create/update.
- `GET`/`POST /api/purposes`, `PATCH`/`DELETE /api/purposes/[id]` — all org-scoped. DELETE
  refuses (409) if grants still link to the purpose (no orphans). Next 16 route params are a
  Promise — `const { id } = await params`.
- UI: `components/purposes/purposes-manager.tsx` (list + create/edit Dialog + delete),
  rendered by the Purposes page. Funder types are toggle buttons (no checkbox component exists).

## Grant tracker + dashboard (done)

- `lib/schemas.ts` — `GrantInput` (create/import) + `GrantPatch` (status/phase/notes) + `GRANT_STATUSES`.
- `GET`/`POST /api/grants`, `PATCH`/`DELETE /api/grants/[id]` — org-scoped. POST verifies the
  purpose belongs to the org and dedupes federal imports by `grantsgov_id`. `phase` must be cast
  to `GrantPhase` (zod gives `number`).
- Both federal AND AI-discovered results import via the same POST (only `discovered_by` differs).
- UI: `components/grants/grant-pipeline.tsx` (tracker grouped by status, inline status/phase
  selects, delete) + refactored `grant-search.tsx` (shared "Import into" purpose selector +
  per-row Import buttons). Grants page composes both and bumps a `version` to refresh the pipeline.
- Dashboard (`app/(app)/dashboard/page.tsx`) is now a `force-dynamic` server component computing
  live aggregates (pipeline value, active count, due-in-30, awarded YTD, upcoming deadlines).

## AI form layer + KB + documents + workspace (done)

- KB CRUD: `GET`/`POST /api/kb`, `PATCH`/`DELETE /api/kb/[id]` (embedding_text kept in sync);
  UI `components/kb/kb-manager.tsx` → knowledge-base page.
- AI form layer (all org-scoped, reuse `lib/anthropic` helpers + `lib/forms.ts`):
  - `POST /api/ai/generate-form` — Claude turns `requirements_raw` into GrantForm fields (zod-validated,
    `randomUUID` ids), upserts `grant_forms`. Adaptive thinking, JSON via `parseJsonFromText`.
  - `POST /api/ai/match-kb` — one Claude call maps fields → best KB entry + drafts answers; sets
    `source:'kb'` + `kb_match_id`, bumps KB `times_used`.
  - `POST /api/ai/draft-narrative` — STREAMING (ReadableStream of text deltas, `thinking:disabled`),
    saves `narrative_draft` on completion. Client reads `res.body` reader. `maxDuration=300`.
    Emits `STREAM_DONE` (lib/ui.ts) sentinel on clean finish; accepts `continue_from` to resume a
    cut-off draft (saved = `continue_from + continuation`). Client detects a missing sentinel as a
    timeout → shows a "Narrative didn't finish" banner with **Finish** (`draft(narrative)`) /
    **Restart** (`draft()`). The top "Draft narrative" button must call `() => draft()` (draft takes
    an optional `continueFrom`).
- `GET`/`PATCH /api/grants/[id]/form` (FormPatch: answers[] + narrative_draft) and `GET /api/grants/[id]`.
- Grant workspace: `components/grants/grant-workspace.tsx` at `/grants/[id]` (generate/match/draft +
  editable fields by section + completion % + narrative editor). Pipeline grant names link here.
- Document vault (Vercel Blob): `GET`/`POST /api/documents` (multipart, org-namespaced blob path,
  25MB cap) + `DELETE /api/documents/[id]` (del blob then metadata); UI documents-manager.
- Activity log helper `lib/activity.ts` (logged on form_generated + narrative_drafted).

Lint note: `react-hooks/set-state-in-effect` (React Compiler rule) errors on a synchronous setState
call from an effect — wrap fetch-on-mount as `useEffect(() => { void (async () => { await load() })() }, [])`.

## Settings (done)

- `GET`/`PATCH /api/org` (profile name/EIN — PATCH admin-only; GET also returns caller `role`).
- `GET`/`POST /api/team` (list + add member, admin-only; dup email → 409 via unique index) and
  `PATCH`/`DELETE /api/team/[id]` (role change / remove — admin-only; can't target yourself).
- UI `components/settings/settings-manager.tsx`: org form, team list (inline role select + remove),
  plan/billing panel (Stripe = V2, disabled). Non-admins see read-only.
- `USER_ROLES`/`OrgUpdate`/`MemberInput`/`MemberPatch` in `lib/schemas.ts`.

All six nav items now route to real features. Adding a member sets a temp password the admin shares;
there's no self-serve invite/reset flow yet.

## V2 (done)

- **Budget builder**: `Budget` type + `budgets()` collection; `GET`/`PUT /api/grants/[id]/budget`
  (one doc per grant, full replace); `BudgetInput` schema; `components/grants/budget-panel.tsx`
  (line items + total + notes) in the workspace.
- **Grant-scoped documents**: `/api/documents` POST accepts `grant_id` (scope 'grant', logs
  doc_uploaded); GET takes `?grant_id=`; `grant-documents-panel.tsx` in the workspace. The
  Documents page still shows the whole vault.
- **Activity log UI**: `GET /api/grants/[id]/activity`; `activity-panel.tsx`. Entries written on
  form_generated, narrative_drafted, status_change, doc_uploaded. Workspace bumps `activityKey` to refresh.
- **PDF export**: client-side `exportPdf()` in the workspace opens a print window built from the
  form answers + narrative (no server/lib dependency).
- **Stripe plan gates (scaffold)**: `lib/stripe.ts` (lazy, build-safe, `billingConfigured()`,
  `priceIdFor`), `lib/plan.ts` (`PLANS` + `memberLimit`). Routes `/api/billing/checkout|portal|webhook`
  (webhook reads raw `req.text()` for signature verify; sets `org.plan` from metadata). Member cap is
  the live gate in `/api/team` POST. Settings shows upgrade/portal when configured, else a "add keys"
  note. **Needs real STRIPE_* keys + BASIC_GRANTS_PLAN/PRO_GRANTS_PLAN to function** (in `.env.example`).
- **Password reset (admin)**: `MemberPatch` now accepts `password`; `PATCH /api/team/[id]` hashes it;
  Settings has a per-member key icon. (Self-serve email invite/reset still deferred — no email provider.)

## Email (Resend) — done & live

- `lib/email.ts` — lazy/build-safe Resend client, `emailConfigured()` (needs `RESEND_API_KEY` +
  `RESEND_FROM`), `sendEmail({to,subject,html,replyTo})`. `RESEND_FROM` must be on the
  Resend-verified domain (**fyht4.com**, e.g. `Grant OS <grants@fyht4.com>`).
- `lib/grant-render.ts` — `renderGrantHtml(grant, form, budget)` builds the complete-grant HTML
  (sections + narrative + budget table). Reusable; good base for a future PDF attachment.
- `POST /api/grants/[id]/email` — emails the complete grant; recipient defaults to the signed-in
  user, optional `to` override; `replyTo` = sender. "Email grant" button in the workspace.
- Team add sends a best-effort welcome email (login link only — **never** the password).
- Verified live: a real send from `grants@fyht4.com` succeeded.

## SEO (done) — public domain getgrantify.com

- Public brand is **"Grantify"** (domain getgrantify.com); internal app stays "Grant OS".
- `app/page.tsx` is now a real public, indexable landing page (was a redirect to /dashboard) with
  hero + features + JSON-LD (`SoftwareApplication`). Proxy leaves `/` public.
- `app/layout.tsx` metadata: `metadataBase`, title template, description, keywords, OpenGraph,
  Twitter card, robots index/follow.
- Metadata routes: `app/robots.ts` (allow `/`, disallow app + /api + /login, sitemap+host),
  `app/sitemap.ts`, `app/manifest.ts`, `app/opengraph-image.tsx` (dynamic `next/og` 1200×630 card).
- All verified live (robots.txt, sitemap.xml, manifest.webmanifest, opengraph-image → image/png).
- Landing CTAs use base-ui `<Button render={<Link/>}>` polymorphism.
- **Parent-org association:** Grantify is a project of **The VA Corp** (www.thevacorp.com). Landing
  JSON-LD uses `@graph` with an Organization node (`parentOrganization` + `sameAs` → thevacorp.com)
  + footer "A project of The VA Corp" link. The high-value inbound link FROM thevacorp.com →
  getgrantify.com must be added on that site (it isn't in this repo).

## Stripe webhook (report saved)

- Full setup report: `docs/stripe-setup.md`. Webhook URL `https://www.getgrantify.com/api/billing/webhook`.
- Events the handler acts on: `checkout.session.completed`, `customer.subscription.updated`
  (added — resyncs plan via `planFromPriceId`), `customer.subscription.deleted`.
- Plans: Free $0 / Basic $5 / Pro $25 (`lib/plan.ts`). Price-id env vars: `BASIC_GRANTS_PLAN`,
  `PRO_GRANTS_PLAN` (both set in `.env.local`). Still needs: `STRIPE_WEBHOOK_SECRET`.

## UI / theme (warm emerald lift)

- Design tokens in `app/globals.css` retuned from pure grayscale to **warm stone neutrals (hue ~83)
  + emerald primary (hue ~162)**, light + dark. Everything reads these tokens, so the whole app
  lifted at once. Radius bumped to `0.7rem`. Accent stays neutral-warm (green reserved for primary).
- Brand mark (emerald "G" tile) added to the sidebar header + landing header; OG image gradient →
  emerald. Active sidebar nav item is emerald (`bg-primary`).
- **Catalyst UI kit**: licensed (Tailwind Plus — license held). Raw kit in `catalyst-ui-kit/` is
  **gitignored** + excluded from `tsconfig` (`exclude`) and ESLint (`globalIgnores`) because its
  bundled demo app has unresolved deps (@heroicons, @/data). Deps installed: `@headlessui/react`,
  `motion`, `clsx`. We adopted Catalyst's *design language* via tokens; swapping in actual Catalyst
  *components* (Button/Input/Listbox/Dialog) surface-by-surface is the optional next UI step.
  Reference: `docs/catalyst.md` → https://catalyst.tailwindui.com/docs.
- UI-only change; no core app logic touched. Typecheck + lint clean.

### Catalyst components adopted (round 2)
- Copied into `components/catalyst/` (committed): `button`, `badge`, `input`, `textarea`, `select`,
  `fieldset`, `link` (Link wraps `next/link`). All have `'use client'`. Deps already installed.
- **All native `<select>` → Catalyst `Select`** (styled-native, drop-in; same value/onChange/options):
  grant-search (purpose), grant-pipeline (status/phase), grant-workspace (field-type), kb/documents/
  grant-documents (category), settings (role ×2).
- **All `Badge` → Catalyst `Badge`** with semantic colors via `lib/ui.ts` (`funderColor`, `statusColor`,
  `sourceColor`): funder-type (blue/violet/amber/zinc), KB category + plan (emerald), source (kb=emerald/
  ai=blue), tags/categories (zinc).
- **Login** page: full Catalyst `Field`/`Label`/`Input`/`Button`. **Settings**: Catalyst `Input`/`Select`/
  `Badge`/`Button` (text actions `color="emerald"` / `outline`); icon-only buttons kept as shadcn
  (imported as `IconButton`) since Catalyst Button has no compact icon size.
- Other pages keep shadcn `Button`/`Input` (now emerald-themed) — Catalyst + shadcn coexist fine.

## Knowledge base feedback loop (done)

- **Read:** `/api/ai/match-kb` fills a form from existing entries.
- **Write (manual):** `POST /api/grants/[id]/promote-kb` + "Save answers to knowledge base" button.
- **Write (auto):** grants PATCH auto-promotes when `status → submitted` (best-effort, logs activity).
- Shared upsert lives in `lib/kb-promote.ts` (`promoteFormToKb`) — new question inserts, existing
  question refreshes its answer (idempotent). Heuristic categorizer maps section/question → KbCategory.
- **Purpose tie:** `KnowledgeBaseEntry.purpose_id` (nullable) ties entries to a project. Promotion
  sets it from the grant's purpose; manual KB create/edit has a Project dropdown; entries show a
  violet purpose badge. `KbInput.purpose_id` (string→ObjectId in routes). Seed ties its KB to the
  seeded purpose. Existing entries without the field read as null (safe).

## Submission details + funding summary (done)

- `GrantPatch` extended with `url`, `deadline_loi/full/report` (ISO→Date in PATCH), `requirements_raw`.
  `GET /api/grants/[id]` returns all of them.
- Workspace **"Submission & deadlines"** card: editable LOI/full/report dates with "in N days / overdue"
  labels + "Where to submit" URL with an Open button.
- Workspace **"What they fund"** card: editable funder-intent text (stored in `requirements_raw`) +
  **"Summarize with AI"** → `POST /api/ai/funding-summary`. It **reads the grant's own guidelines**
  (federal → live `fetchGrantsGovOpportunity`; else stored `requirements_raw`/`notes`) and summarizes
  in ONE fast Claude call — **no web search** (that hung/timed out). `maxDuration=60`; client has a
  90s AbortController timeout. `requirements_raw` feeds generate-form + draft-narrative prompts so
  wording aligns with funder intent. AI-discovered imports prefill it from the discovery summary.

## AI usage credits (done)

- `lib/credits.ts` — bills **2× the raw Anthropic cost** of each call against an org credit
  balance (`Org.ai_credits_cents`, cents). Pricing per-token: sonnet-4-6 $3/$15, opus-4-8 $5/$25,
  haiku $1/$5 per 1M; web search ~$0.01/req; cache read 0.1× / write 1.25×. `billedCents`,
  `getCreditCents` (backfills `STARTER_CREDITS_CENTS`=$5 for legacy orgs), `hasCredits`,
  `chargeUsage`, `addCredits`. `CREDIT_PER_REUP_CENTS`=$5.
- Every AI route gates on `hasCredits` (402 when empty) and calls `chargeUsage(orgId, model,
  response.usage)` after each Claude call — discover (per pause_turn iteration), generate-form,
  match-kb, draft-narrative (from `aiStream.finalMessage()`), funding-summary.
- Top-up: `POST /api/billing/credits` (admin, Stripe one-time payment, `TOKEN_REUP_PLAN`, qty 1–50);
  webhook branches on `metadata.type==='credits'` → `addCredits(units × $5)`. Subscription checkout
  unchanged (branch on metadata).
- Dashboard "AI credits" card shows balance + admin BuyCredits (units × $5 → Stripe).
- `TOKEN_REUP_PLAN` in `.env.local` (set) + `.env.example`. Admin org funded to $100 for testing.
- Web search per-request cost is an ESTIMATE — tune `WEB_SEARCH_PER_REQUEST` in `lib/credits.ts`.

## Active AI instructions + per-section polish (done)

- `Org.ai_instructions` — house guidance (voice/strategy/positioning), editable by admins in
  Settings (Organization card). `OrgUpdate.ai_instructions`; `GET /api/org` returns it.
- `lib/org-ai.ts`: `getActiveInstructions(orgId)`, `getCompanyContext(orgId)` (KB Q&A, truncated),
  `instructionsBlock()` prompt helper.
- Injected into prompts: `generate-form`, `funding-summary` (instructions), `draft-narrative`
  (instructions + company info; also told to clean up each section as it writes).
- `POST /api/ai/polish-field` ({grant_id, field_id}) — rewrites one field answer using
  instructions + company info + funder context, truthfully (no invented facts); saves it
  (`source: 'team'`), credit-gated + charged. Per-field **Polish** button on text/textarea fields
  in the workspace (saves first, then polishes, then `setForm`).
- **Letter of intent**: `POST /api/ai/draft-loi` ({grant_id}) — non-streaming, drafts a 1-page LOI
  from the answered fields + instructions + company info; saves `GrantForm.loi_draft`. Workspace
  "Letter of intent" section (generate/edit/save, 90s client timeout). `FormPatch.loi_draft` saves edits.
- **Export completeness**: both PDF export (`exportPdf`) and email (`renderGrantHtml`) include
  LOI + form Q&A + narrative (+ budget on email). The email **attaches the actual supporting-doc
  files**: the route downloads each grant doc from the private blob store (`get(pathname,
  {access:'private'})` → `Buffer`), passes them to Resend via `sendEmail({attachments})`. Total
  capped at 20 MB (Resend's limit is 40 MB); anything over the budget or that fails to fetch is
  skipped and listed under "Too large to attach — request separately". `renderGrantHtml` takes
  `{attached, omitted}` and the email body lists both. (PDF export still lists doc names only.)
- **Billing always shown**: `billingConfigured()` only needs `STRIPE_SECRET_KEY` (set, along with
  BASIC/PRO/TOKEN price ids — only `STRIPE_WEBHOOK_SECRET` is still unset for prod webhooks). The
  Settings "Plan & billing" card no longer shows the "not configured / add these envs" placeholder;
  admins always get the upgrade/manage buttons (the routes 503 with a clear error if a key is ever
  missing).
- **Org logo**: stored as a **data URI** on `Org.logo_url` (NOT a blob — the Blob store is private,
  so a public logo URL isn't available; a data URI embeds cleanly in the print PDF + email). Set in
  Settings → Organization (file→`FileReader.readAsDataURL`, <300KB, image/* only) and saved via the
  existing `OrgUpdate.logo_url` PATCH (zod refines to `data:image/…` or `''`). Rendered in the
  `exportPdf` header, `renderGrantHtml` header (email route passes `org.logo_url`), and returned by
  `GET /api/org`. Note: some email clients strip `data:` `<img>` — logo always renders in the PDF.
- Every AI op is scoped to the actively-worked `grant_id` and includes that grant's funder intent
  (`requirements_raw`) + funder — so the org instruction always applies *with that grant's intent*.
- `PLAIN_TEXT_RULE` (org-ai.ts) is appended to the prose prompts (summary/narrative/polish + a note
  on generate-form) so outputs are plain text — no `**`/Markdown that would render literally in
  PDF/email/form surfaces.

## AI discovery outage: `container_id` on pause_turn resume (fixed 2026-09-07)

**Symptom:** "Discover with AI" failed on the live site with a wall of JSON:
`400 {"type":"error","error":{"type":"invalid_request_error","message":"container_id is
required when there are pending tool uses generated by code execution with tools."}}`.

**Cause:** the `_20260209` web_search/web_fetch tools are the *dynamic-filtering* variants,
which run **code execution** inside an Anthropic-hosted container. When such a turn returns
`stop_reason:'pause_turn'`, its pending tool uses live in that container, so the resume call
must carry the top-level `container` param (the id off the paused response). Our resume loop
re-sent `createParams` verbatim → the API rejected the **resume**, never the first call.
That's why it was intermittent: short runs finish in one turn and never pause; the longer,
more thorough discoveries always died. Latent since the verify-by-fetch work (6cce8ee).

**Fix** (`app/api/ai/discover/route.ts`, the only route using web tools):
1. Capture `response.container?.id` *before* reassigning `response`, and pass it as
   `container` on every resume.
2. If the loop exhausts (`guard` 8) while still `pause_turn`, return a plain 504 instead of
   falling through to a confusing "Could not parse JSON from the AI response."
3. The catch block no longer echoes the upstream error to the browser — the Anthropic SDK
   formats `APIError.message` as `<status> <raw JSON body>`, which is what the user saw.
   Real detail now goes to `console.error` (Vercel function logs); the client gets a generic
   message. Messages we author ourselves still pass through.

Pattern + SDK shapes saved in `docs/anthropic-web-tools.md`. **Any future server-tool loop
must pass the container id** — the same trap applies to code execution generally.

## Model pin → `claude-sonnet-5` (2026-09-07)

Was `claude-sonnet-4-6`. Sonnet 5 reaches roughly the old Opus tier on agentic work at a
lower rate ($2/$10 per 1M vs $3/$15). **It is not a 33% saving:** Sonnet 5 uses the newer
tokenizer (~30% more tokens for the same text), so real spend is roughly a wash. The win is
quality, not cost.

- `max_tokens` raised ~30% on every AI route (discover/narrative/generate-form/match-kb
  8000→12000, loi/polish 2000→3000, funding-summary 1500→2000) so 4.6-era budgets don't
  truncate under the new tokenizer. Output is billed per *actual* token, so headroom is free.
- `lib/credits.ts` **PRICES gained `claude-sonnet-5` ($2/$10) and `claude-opus-5` ($5/$25)**.
  This was a live billing bug waiting to happen: the table only knew 4.6/4.8/haiku and fell
  back to Sonnet 4.6's $3/$15, so any `ANTHROPIC_MODEL` override silently mis-billed.
  `DEFAULT_PRICE` is now the *most expensive* known rate (never silently eat margin) and an
  unknown model logs a warning.
- Breaking changes checked and clear: no `budget_tokens`, no `temperature`/`top_p`/`top_k`,
  no assistant prefill anywhere (the pause_turn `role:'assistant'` push is a resume, legal).
- **Not yet done — Opus 5 blocker.** Five routes run `thinking:{type:'disabled'}` (discover,
  draft-loi, draft-narrative, funding-summary, polish-field). On Opus 5 that combination can
  make the model emit a tool call as *plain text* instead of a `tool_use` block — the turn
  succeeds and the tool never runs, worst on tool-heavy search. Before pinning Opus 5, move
  those to `{type:'adaptive'}` + `output_config.effort` 'low'/'medium'.
- **Prompt re-tuning still owed (`[TUNE]`, not blocking).** Sonnet 5 follows instructions more
  literally, so holdover style directives can over-apply, and with thinking off it is *less*
  tool-eager — discovery's "METHOD (do this for real — do not skip)" block is now load-bearing.
  Worth reviewing narrative/LOI voice against real output before calling the migration done.

## Federal search now uses the Purpose (2026-09-07)

**Reported:** federal results looked "off topic and unrefined".

**Confirmed cause: the federal search never used the Purpose at all.** The route
whitelisted only keyword/oppStatuses/agencies/rows/startRecordNum, and the client sent just the
free-text box; `purposeId` was read *only* for the import payload and AI discovery. Worse, the
client sent `keyword: kw || undefined`, so an EMPTY search box sent no keyword and Grants.gov
returned the first 25 of **all 1024** open opportunities — i.e. random noise.

**What changed**
- `POST /api/grants/search` accepts `purpose_id` and derives the query from that Purpose
  (org-scoped load — never by id alone). It now also **requires a session**: it reads org data,
  and shouldn't be an open proxy. Explicit `keyword` still overrides the derived one.
- `buildFederalQueryFromPurpose` (lib/grantsgov.ts) does the mapping; `applied` comes back in the
  response so the UI shows *why* results appeared instead of refining invisibly.
- Empty search with no purpose/keyword/filters now 400s instead of dumping everything.
- Code lists moved to **`lib/grantsgov-codes.ts`** (pure data, client-safe) so the UI can render
  filter dropdowns without pulling the server-only fetch layer into the browser bundle.
- UI: purpose label changed from "Import into" to "Purpose", eligibility + category dropdowns,
  a "Refined by purpose — …" line, and a one-click "Narrow to <category>" button.

**Everything above is measured against the live API, not assumed** — full evidence tables in
`docs/grants-gov-api.md` → QUERY SEMANTICS. The three that matter:
1. **Comma lists return ZERO.** `'ED'`=146, `'ST'`=315, `'ED,ST'`=**0**. Same for eligibilities
   and oppStatuses. `searchGrantsGov` now throws on a comma rather than silently finding nothing.
2. **Bare multi-word keywords BROADEN** (they OR): `education youth STEM`=485 vs `STEM`=129.
   **Quoting narrows**: `"early childhood"`=24 vs 463. Quoted phrases union exactly (2+22=24).
3. **Auto-applying a funding category is destructive** — 205→6, 87→**0** — because Grants.gov's
   category tagging is sparse. So it is SUGGESTED, never forced.

**Honest limitation (not fixed, can't be from this API):** Grants.gov has **no relevance sort**
(`sortBy:'relevance'` → 0) and matches full text across the entire synopsis, so a research grant
that merely mentions "homelessness" sits alongside a real housing program, in date order. We can
only shrink the match set, not rank it. Optional next step: client-side re-rank of the visible
page by how many focus-area terms hit the title.

## BUG: funding-stats cron has been a no-op since it shipped (fixed 2026-09-07)

Same root cause as #1 above. `app/api/cron/funding-stats/route.ts` queried
`oppStatuses: 'forecasted,posted'`, which returns **0**. So every category stored
`open_count: 0` / `amount: 0`; `getFundingStats()` drops rows with `amount <= 0`, fell back to
`DEFAULT_FUNDING_STATS`, and **the landing hero has been showing hardcoded estimates all along**
while the cron appeared to succeed. Now runs `posted` and `forecasted` as two calls and sums them.
Worth a manual cron trigger to backfill real numbers.

## AI discovery split into two phases (2026-09-07)

**Reported:** discovery failed with a raw `HTTP 504 — the request timed out` and returned nothing.

**Cause:** a platform timeout, not our 504 (ours returns JSON with a friendly `error`; the client
showed its generic fallback, which only fires on a non-JSON body). The org is on **Vercel Pro**, so
`maxDuration = 300` WAS honoured — one request genuinely burned a full 5 minutes doing a web search
plus six `web_fetch` verifications inline. 300s is the cap, so raising it isn't an option: the work
had to be split.

**New shape — one candidate at a time, so a timeout costs one lead instead of the whole run:**
- `POST /api/ai/discover` — PHASE 1, **search only** (`web_search`, no fetch), returns
  `{candidates:[{name,funder,url}], skipped_count}`. Fast. Dedupes against already-imported grants
  BEFORE any verification is paid for.
- `POST /api/ai/discover/verify` — PHASE 2, verifies **ONE** candidate (`web_fetch`, max_uses 2),
  runs the qualification gate, returns `{verified:true,grant}` or `{verified:false,reason}`.
  `maxDuration = 120`. An unconfirmable candidate is a normal 200 outcome, not an error.
- Client (`grant-search.tsx`) calls phase 1, then loops phase 2 **sequentially**, appending each
  verified grant to the list as it lands and showing "N of M checked". A failed candidate increments
  the excluded count and the loop continues; on any error the partial results are KEPT.
- `lib/discovery.ts` — shared schemas + `qualifyOne`, `isLive`, `loadExistingKeys`,
  `loadOrgContext`, so the two routes don't duplicate the qualification contract.

**SECURITY — new SSRF boundary.** Phase 2 takes the candidate URL from the CLIENT, and the server
fetches it in `isLive()`. `isFetchableUrl()` now blocks non-http(s), localhost/.local, and private
/loopback/link-local/CGNAT/multicast addresses, resolving hostnames via DNS first (every resolved
address must be public). Without it a caller could point us at `169.254.169.254` (cloud metadata)
and use the server as a probe. **Verified with 21 cases** — including the bypass the first
implementation had: Node normalizes `[::ffff:127.0.0.1]` to the hex form `::ffff:7f00:1`, which the
dotted-quad check missed. Decimal (`2130706433`), hex (`0x7f000001`) and octal (`0177.0.0.1`) IP
spellings are all covered too.

**Cost note:** this is now 1 + N Claude calls instead of 1, each charged via `chargeUsage`. Slightly
more overhead per run (each verify call re-sends org context), but the run actually completes.

**VERIFIED LIVE** (2026-09-07, real API key, `claude-sonnet-5`): phase 1 **8.2s** → 6 candidates;
phase 2 **8.1s** → verified, schema OK, qualification gate PASSED with real eligibility text. A
6-candidate run is now ~56s across 7 short requests. A later run also confirmed the gate correctly
EXCLUDES a real grant whose deadline has passed.

## ROOT CAUSE of the discovery timeouts: the dynamic web-tool variants (2026-09-07)

The two-phase split above helped, but it was treating a symptom. Measured with a real key, same
prompt, `claude-sonnet-5`:

| Tool variant | Time |
|---|---|
| `web_search_20250305` (basic) | **7.6s** |
| `web_search_20260209` (dynamic) | **315.3s** |
| `web_search_20260209` (dynamic), max_uses 2 | 331.6s — `max_uses` is NOT the lever |
| `web_fetch_20250910` (basic) | **5.7s** |
| `web_fetch_20260209` (dynamic) | 20.8s |

**The dynamic-filtering variants are ~40x slower for search** because they run code execution in a
container under the hood — the same container that caused the `container_id` bug. That one line in
`lib/anthropic.ts` is why discovery blew past Vercel's 300s cap and returned nothing.

`WEB_SEARCH_TOOL` / `WEB_FETCH_TOOL` now use the **basic** variants. We do our own verification and
qualification anyway, so the dynamic filtering bought little for that latency. Full evidence in
`docs/anthropic-web-tools.md`. **Keep the `container` handling in the resume loops** — it is inert
with the basic variants but required if anyone switches back.

Phase-1 prompt also gained **URL RULES** after a live run returned `instrumentl.com` aggregator
links and one mis-attributed funder (a lego.com page credited to Texas Workforce Commission). It now
requires the funder's own domain and rejects aggregators/listing sites; the re-run returned 4/4 real
funder domains (societyforscience.org, twc.texas.gov, greatertexasfoundation.org, tea.texas.gov).

## Per-task models + search quality work (2026-09-29)

### Models are now chosen PER TASK, and `thinking` must never be hardcoded

`lib/anthropic.ts` gained `AiTask`, `modelFor(task)` and **`requestBaseFor(task)`**. Every AI route
now spreads `...base` instead of setting `model`/`thinking` itself, and bills `chargeUsage(orgId,
base.model, ...)`.

This is not cosmetic — **the legal `thinking` shape depends on the model**, measured live:

| model | `thinking:'disabled'` | `thinking:'adaptive'` |
|---|---|---|
| claude-sonnet-5-5 | **400** | OK |
| claude-opus-5-5 | **400** | OK |
| claude-haiku-4-5 | OK | **400** |
| claude-sonnet-5 | OK | OK |

Six routes hardcoded `disabled`, so a bare model swap would have 400'd everything. `requestBaseFor`
derives thinking (and `output_config.effort`) from the model family. Override one task with
`ANTHROPIC_MODEL_<TASK>`, or all with `ANTHROPIC_MODEL`.

**Assignments:** Opus 5.5 for prose the customer is judged on (narrative, LOI, polish,
purpose-assist); Sonnet 5.5 for structured/high-volume work (discover, verify, generate-form,
match-kb, funding-summary). Haiku 4.5 is deliberately unused — fastest, but it returned
**unparseable JSON** on the phase-1 shortlist and every task here needs structured output.

**Measured basis (single runs, treat as direction):**
- Phase-1 search: Sonnet 5.5 @ medium **6.7s / 6 candidates** vs the old Sonnet 5 + thinking-off
  baseline **13.5s / 4**. Adaptive thinking is faster AND better here, not slower.
- Verification honesty: for a program whose deadline had passed, **Sonnet 5 returned
  `verified:true`** while its own prose said "not currently accepting applications". **Sonnet 5.5
  returned `verified:false`** citing the passed date. False positives reach the user as real grants,
  so this is the single strongest reason for 5.5 on `verify`.

### Pricing (verified against the docs 2026-09-29)

`lib/credits.ts` now prices sonnet-5-5 ($2/$10), **opus-5-5 ($4/$20)**, fable-5-1, and the older
models. **Opus 5.5 is cheaper AND better than Opus 5 ($5/$25), so Opus 5 is strictly dominated** —
never pin it. `ModelPrice` gained `cacheReadMult` because the cache-read discount is NOT uniform
(0.05x on Opus 5.5, 0.025x on Fable 5.1, 0.1x elsewhere); the old hardcoded 0.1x would overcharge.
Web search is **$10/1,000 searches** — the previous estimate was exactly right. Web fetch is free
beyond tokens, so it is deliberately not charged.

### Purpose AI assist (new) — `POST /api/ai/purpose-assist`

Plain English in, a drafted Purpose out (name/description/focus_areas/geography/target_amount/
grant_types + a `rationale` line). It **fills the create form and saves nothing** — the user always
reviews. Offered on create only, never on edit (silently overwriting real values would be hostile).

This is the highest-leverage accuracy lever in the app because `focus_areas` are sent VERBATIM as
quoted phrases to Grants.gov and as the AI discovery search terms, so the prompt optimizes them as
SEARCH TERMS, not prose.

### Federal search: relaxation ladder + client-side re-ranking

**The purpose-assist work exposed a flaw in the earlier "be specific" rule.** Quoted phrases are
EXACT matches, so an over-specific purpose matches nothing: an AI draft produced
`"middle school robotics programs" "afterschool STEM enrichment" ...` → **0 hits**, worse than the
naive `"youth programs"` → 3. Precision is worthless on an empty result set.

Fix — `buildFederalQueryFromPurpose` now also returns **`fallbackKeywords`**, a broadest-last ladder
(all phrases → two most generic → single most generic → longest single WORD unquoted). The route
walks it until something returns, and reports each broadening in `applied.notes`. Verified: the
robotics purpose now resolves 0 → 0 → 0 → **1 hit**.
**Honest limit:** the ladder guarantees non-empty, NOT relevant — that 1 hit is unrelated, because
Grants.gov genuinely has no federal after-school-robotics program for nonprofits. The UI shows the
broadening note so the user can see why.

`relevanceScore(title, terms)` re-orders the returned page (title match ≫ synopsis match, which is
all the API matched on). **Measured effect is modest:** on a 189-hit search it pushed "Research
Initiatives at the Naval Postgraduate School" (score 0.00) out of the top 6 and pulled up a youth
reentry program — 1 of 6 changed. It cannot reach the other 164 hits, because `sortBy:'relevance'`
returns zero and there is no server-side ranking. `applied.ranked` says when it ran.
`applied.resolved_keyword` pins the post-ladder keyword so paging replays the same search.

### Discovery speed: verification now runs concurrently

Phase-2 verification was a sequential `for` loop (~6 x 5s of dead time). It is now a bounded worker
pool (CONCURRENCY = 3) that still appends each verified grant as it lands, with functional
setState for progress/excluded because workers finish out of order.

## Purpose assist is now VALIDATED, and the ladder no longer manufactures junk (2026-09-29)

Two corrections to the work earlier the same day, both found by testing rather than reasoning.

### 1. Focus areas are checked against the live federal index before the user sees them

`/api/ai/purpose-assist` now probes every drafted focus area against Grants.gov as the exact quoted
phrase the search will really use (free, keyless, parallel) and returns `focus_area_stats`
(`{term, federal_hits}`) plus `federal_coverage`. The dialog renders a badge per term — emerald when
it matches open federal grants, amber at zero. A drafted phrase can read beautifully and match
nothing, so the user now sees the real number instead of taking the draft on trust.

If EVERY term is zero, the route asks once for broader additions and keeps the specific ones (a
zero-hit phrase is often still excellent for foundation money, which AI discovery finds on the open
web). **Measured honestly: that broadening pass did NOT rescue the hard case** — for after-school
robotics, all 6 terms still returned 0, including "21st Century Community Learning Centers", a real
federal program name. It is kept because it is cheap and may help elsewhere, but it guarantees
nothing. The real backstop is below.

### 2. The relaxation ladder's single-word rung was actively harmful — removed

The ladder previously ended with the longest single WORD. Measured result: the robotics purpose
relaxed to the bare word **"communities" → 181 hits** of urban forestry and disaster-relief grants,
presented to the user as matches.

**Showing junk is worse than showing nothing.** It wastes the user's time and teaches them not to
trust results. The ladder now stops at phrase rungs, and the route detects the dead end instead:

`low_confidence` is set when the query had to broaden AND either the result set is empty or nothing
on the page mentions the purpose's terms in its title. The UI then says plainly that federal funding
looks unlikely for this project and points at AI discovery, where foundation and corporate funders
for niche or local programs actually live.

Verified across three purposes:

| purpose | result |
|---|---|
| after-school robotics | 0 hits, honest empty + "try AI discovery" (was 181 junk hits) |
| downtown shelter | 2 real matches, no warning |
| youth STEM | 189 hits, best title score 0.67, no warning |

**The product lesson worth keeping:** federal is simply the wrong index for niche, local programs.
The right behaviour is to say so quickly and route the user to private funders, not to keep
loosening the query until something — anything — comes back.

## Purpose PORTFOLIO builder — mission in, several purposes out (2026-09-29)

**Corrects the intent of the single-purpose assistant.** Most orgs (including the user's own) run
several programs at once, so the useful question is not "describe one project" but *"which of the
things we already do should we chase money for, and where is money actually available?"*

`POST /api/ai/purpose-portfolio` takes the org's mission/slogan plus example programs and proposes
N distinct Purposes (default 4, max 6) in ONE model call. Existing purpose names are passed in so it
proposes new pipelines instead of duplicates. Nothing is written — the user picks which to create,
and `components/purposes/purpose-portfolio.tsx` bulk-creates them via the existing POST /api/purposes.

**Availability is measured, not guessed.** Every proposal is checked against the live federal index
before display: each focus area individually (`countFederalMatches`) and the whole purpose through
the same relaxation ladder the real search walks (`countFederalForPurpose`), so `federal_hits` is
the number the user would actually get. Proposals are ranked by that, and a count that came only
from a BROADENED query is divided by 10 in the ranking and labelled "broad match" — a weak signal
must not outrank a real one.

Live result from a five-program Austin nonprofit mission (Opus 5.5, ~20s for the draft):

| federal hits | proposal |
|---|---|
| 38 | Reentry Workforce Readiness |
| 4 | Child & Family Hunger Relief |
| 0 | Middle School Robotics & Coding Pipeline |
| 0 | Eviction Prevention & Housing Stability |
| 0 | Senior Aging-in-Place & Medical Transportation |

That ordering is the product: it tells the team where federal money actually is, and the zero rows
are explicitly kept as "still worth creating for AI discovery of foundation/corporate funders".

### Both purpose paths are kept, deliberately

They answer different questions and neither replaces the other:
- **Portfolio builder** (panel on the Purposes page) — "we run several programs; which should we
  chase money for?" Mission in, several purposes out, ranked by measured availability.
- **Single assist** (inside the New purpose dialog, create only) — "I already know the one project
  I want funded." Plain English in, one purpose out.

The portfolio card links across to the single path, because a user landing on the page sees the big
panel plus a plain "New purpose" button and has no way to know that button also has AI help.

### Mission is REQUIRED, and we check before asking

`getOrgMission(orgId)` (lib/org-ai.ts) reads the knowledge base (category `mission`). `GET
/api/ai/purpose-portfolio` returns it so the UI never asks a team to retype something they already
told us. POST requires a mission from EITHER source and 400s with `needs_mission: true` otherwise.
A freshly typed mission is saved to the KB (best-effort) so it is entered once — and because every
AI route already reads the KB for org context, that also improves narratives, LOIs and discovery.

### Two bugs this work surfaced

1. **Inconsistent probe filters.** Per-term counts ran unfiltered while the whole-purpose count
   filtered to 501(c)(3) applicants, so the numbers shown side by side answered different questions
   ("STEM education" reported 17 unfiltered, 0 filtered). `countFederalMatches` now takes the
   eligibility and both callers pass `DEFAULT_ELIGIBILITY`.
2. **`.map(countFederalMatches)` passed the array INDEX as the eligibility argument** — caught by
   the compiler only because the parameter was added. Both call sites now wrap in an arrow. Worth
   remembering: never pass a multi-arg function directly to `.map`.

## Bot-proofing public signup and login (2026-09-29)

Public surface is small — only `/register`, the NextAuth credentials endpoint, the Stripe webhook
(signature-verified) and the cron route (CRON_SECRET). So the abuse vectors are **fake account
creation** and **credential brute force**. Both are now defended.

### Registration — four independent layers

No single check is strong alone; a bot has to beat all four.

1. **Honeypot** (`company_website`) — already existed.
2. **Signed timing token** (`lib/form-token.ts`) — the form carries an HMAC-signed timestamp minted
   at render. Rejects instant submits (`too-fast`, under 2.5s) and direct POSTs that never loaded
   the page (`missing`). Signed with AUTH_SECRET so a bot can't backdate it — verified that a real
   signature replayed against a different timestamp is rejected.
3. **IP rate limit** (`lib/rate-limit.ts`) — 3/hour and 10/day per IP. Safe to set this low because
   registration creates a NEW ORG; team members arrive by invite, so one office never needs many.
4. **Disposable-email block** — a short, curated list of high-volume throwaway providers (plus the
   `mail.yopmail.com` subdomain trick). Deliberately not exhaustive: a huge list goes stale and
   risks blocking a real nonprofit.

Every bot rejection returns the SAME generic message so a script can't tell which layer caught it
and tune around it; the real reason is logged. Two exceptions return something actionable because
they are honest user situations: an expired token ("refresh and try again") and a disposable address
("use your organization email").

**`/register` MUST stay `force-dynamic`.** The token is minted at render, so a prerendered page
would hand every visitor one stale token and, six hours after deploy, reject EVERY signup as
expired. Verified in the build output: `ƒ /register`.

### Login — brute-force throttling in `authorize()`, not the server action

Enforced inside `authorize` on purpose: anything can POST straight to
`/api/auth/callback/credentials`, so a limit in the login server action alone is trivially bypassed.

- Only **failures** count; a success clears the account counter. Counting every attempt would
  throttle a shared office IP for signing in normally.
- 20 failures / 15 min per IP, 10 per account-from-one-IP.
- The per-account key **includes the IP on purpose**. Keying on email alone would let anyone lock a
  known user out of their own account by spamming bad passwords — turning the defence into a DoS
  against your own customer.
- When the IP can't be determined, the IP-wide limit is SKIPPED (everyone would share one bucket
  and throttle each other); the per-account limit still applies.
- A throttled login returns the same generic failure — never confirm that an account exists or that
  a lockout is active.

### The rate limiter FAILS OPEN, deliberately

`lib/rate-limit.ts` is Mongo-backed (fixed windows, TTL index, so it self-cleans and needs no new
infrastructure). If Mongo is slow or unreachable it **allows** the request and logs. A limiter that
failed closed on a database blip would lock every real user out of sign-in — a self-inflicted
outage far worse than the abuse it prevents.

Known trade: fixed windows allow a burst across a boundary (up to 2x over two adjacent windows).
Accepted for the simplicity; the limits are low enough that the burst is harmless.

### NOT done, on purpose

- **Email verification.** The strongest anti-fake-account measure, but it gates real users behind a
  working mailbox and needs a token, a verify page and a resend path. Shipping that unattended
  risks locking out legitimate signups. Resend is already configured, so it is the natural next
  step — do it while awake.
- **CAPTCHA / Cloudflare Turnstile.** Needs an account and keys that only the owner can create. The
  four layers above are the no-new-dependency defence; Turnstile is the upgrade if real abuse shows
  up in the logs (grep for `[register] blocked:`).

Tested: 20 assertions covering token forgery/replay/timing, disposable domains, and live rate-limit
increment/peek/reset behaviour — all passing.

## AI discovery was too strict and returned nothing — loosened (2026-10-12)

**Reported:** private-grant AI search "is too limiting and returns nothing every time".

**Cause, and it was one rule.** `qualifyOne` DELETED any grant whose `deadline_kind` was 'fixed'
with a date in the past. Most foundation grants are ANNUAL, so their page almost always shows a
closed cycle ("applications closed Feb 15, reopen in December") — a real, fundable, recurring
opportunity that we threw away. The verify prompt compounded it by demanding a CURRENTLY OPEN
program with confirmed eligibility, so Sonnet 5.5 (correctly strict) returned `verified:false` for
anything it couldn't fully confirm, and that was dropped too.

### Nothing real is discarded any more — it is TIERED

`DISCOVERY_STATUSES = ['open','recurring','unconfirmed']`. `deadline_kind` gained `'annual'` and
`'unknown'`, plus a `next_cycle` free-text field. `qualifyOne` now hard-drops ONLY what is fake,
dead or already yours (unparseable/non-http URL, dead link, duplicate) and labels everything else:

| situation | before | now |
|---|---|---|
| fixed deadline in the past | **deleted** | `recurring` — "Last cycle closed X — likely annual" |
| no deadline stated | **deleted** | `unconfirmed` — "worth checking directly" |
| no eligibility stated | **deleted** | kept, tier downgraded to `unconfirmed` |
| dead link / duplicate | dropped | dropped (unchanged — this is the anti-fabrication bar) |

The verify prompt now says **REPORT, DO NOT GATEKEEP**: `verified:false` is only for "not a grant
program at all". `eligibility` is no longer `min(1)`, and the schema uses `.catch()` so one odd
field can't void a whole result.

### New: a funder directory (who to check by hand)

Phase 1 returns `{candidates, funders}` instead of a bare array. `funders` is a research list — up
to 12 organizations KNOWN to run grant programs, with focus and cycle, no deadline required. It
stays useful when nothing is open today, which is the normal state of foundation funding.

A candidate whose verification FAILS is demoted into this directory rather than discarded — a
`web_fetch` that can't load a page is usually the funder's site refusing a bot, not proof the grant
is fake. (Measured: 2 of 5 candidates failed that way in testing.)

### New: `POST /api/ai/grant-refresh` — pull from the grant's spec sheet

Re-reads a tracked grant's own page and pulls current details back in (deadline, amounts,
eligibility, requirements). This is what makes a `recurring` grant actionable: it sits in the
pipeline with last year's dates until the new cycle opens, then one button updates it. Refreshes
only funder-published facts — never status, phase, notes, narrative or form answers. Re-checks the
stored URL with `isFetchableUrl` first, because a stored URL is still user-supplied (SSRF).
"Refresh from source" button lives in the workspace's Submission & deadlines card.

### Measured result

Same purpose that previously returned nothing (after-school robotics, Austin):

| | before | after |
|---|---|---|
| grants shown | 0 | **3** (1 open, 2 unconfirmed) |
| funders to check | 0 | **10** |

Phase 1 ~14s. The honest caveat: `unconfirmed` means exactly that — the user still has to open the
page. That is the right trade against showing nothing at all.

## "Import button is dead on federal grants" — two linked bugs (2026-10-12)

**Reported:** the Import button does nothing on federal results.

It was not dead, it was **disabled** — and the reason was invisible. Grants are imported INTO a
purpose, so with no purpose selected the button is correctly disabled, but the only explanation was
a `title` tooltip, which reads as a broken control and never appears on touch at all.

**Why you could even get there** — a regression from the purpose-driven search work. The empty-
search guard was:

```ts
if (!keyword && !fundingCategories && !input.eligibilities && !input.agencies) // 400
```

but the UI sends `eligibilities` on EVERY search (it defaults to 501(c)(3)), so the guard never
fired. A bare Search therefore returned ~500 topically unrelated grants with no purpose set, and
every Import button on them was disabled. An applicant-type filter narrows WHO may apply, never
WHAT the grant is about, so it is no longer counted as a real query. The guard now checks keyword /
category / agency only. (A purpose-driven search still passes: the purpose sets `keyword` at
line ~130, before the guard at ~152.)

**Fixes**
1. Guard ignores `eligibilities`, so an unfiltered dump is actually prevented this time.
2. The button LABELS its own state — "Pick a purpose" instead of a silent disabled "Import".
3. A banner above the results explains it before the user reaches for the button.
4. **`importGrant` no longer swallows errors.** It caught every failure and did nothing, so a real
   import failure was indistinguishable from a dead button — which is how this surfaced as a bug
   report in the first place. Failures now render.

Note for future debugging: an already-imported federal grant is NOT a failure path — the route
returns `200 {duplicate:true}` and the client marks it Imported. That was ruled out early.

## Status — what's next (still deferred)

1. ~~Token-based self-serve password reset~~ DONE 2026-12-10 (emailed code). Still open: invite-accept (welcome email
   is a login link only).
2. Atlas Vector Search for KB matching at scale (`embedding_text` reserved).
3. Real Stripe end-to-end verification once keys/prices exist (checkout + webhook).
4. Optional: PDF attachment on the grant email (needs a PDF lib; HTML body works today).
3. Knowledge base CRUD + matching, document vault (Vercel Blob), budget, PDF export, activity log.
4. Stripe scaffold (plan gates) — V2.

## KB matching note (spec ambiguity to resolve)

The spec describes KB matching two ways: "string similarity on question text" AND an
`embedding_text` field implying vector search. Decide before building `/api/ai/match-kb`:
start with Claude-judged semantic match over KB entries (simple, no vector infra), or add
Atlas Vector Search later if recall needs it. `embedding_text` is retained for the latter.

## Rollout welcome email cron (2026-12-10)

**Ask:** thank every user for supporting the rollout, give them the tech-support contact, and list
what shipped — as a cron worker, not a signup hook (users who registered before this existed must
get it too, and registration never sent a welcome; only team-add did).

- `lib/welcome-email.ts` — pure `renderWelcomeEmail()` (subject/html/text). Copy lives in one place;
  `WHATS_NEW` is the per-release feature list. Every dynamic value is `escapeHtml`'d (name/org are
  user-typed; the email goes out under our domain). `APP_URL` is validated to http(s) so a bad env
  can't mint a `javascript:` link.
- `GET /api/cron/welcome-emails` — daily at 14:00 UTC (`vercel.json`), 200 sends/run spaced 600 ms (Resend’s
  default limit is 2 req/s), so a backlog drains across ticks. **Exactly-once:** each user is
  claimed via atomic `findOneAndUpdate` (`welcome_email_claimed_at`), sent, then stamped
  `welcome_email_sent_at`. A claim older than 15 min is treated as stale (crashed run) and retried;
  a send failure releases the claim immediately. Two overlapping runs cannot double-send.
- **Fails closed** without `CRON_SECRET` (503) — unlike funding-stats (F11), because the downside
  here is a stranger triggering outbound mail. Nothing from the request is used as input.
- Support contact: `SUPPORT_EMAIL` env, else the address inside `RESEND_FROM`; also set as Reply-To.
- Preview without DB/keys: `npm run email:preview -- <out.html> [name] [org]` prints the text and
  writes the HTML. Not sent live yet — `.env.local` was absent in the working checkout when built.

## Platform admin + support messaging (2026-12-10)

**Ask:** an operator console for the platform itself, plus a simple in-app messaging channel so paying
customers can send help or recommendation requests.

### Platform admin is a FLAG, not a fourth role
`role` is checked as `role === 'admin'` in ~12 places and is assignable by customer org admins in
Settings. A `superadmin` role value would silently fail every one of those checks and could be handed
to a teammate by a customer. So `users.platform_admin: boolean` is a separate field: absent on every
existing user (reads false), never in any customer-facing schema, settable only by the script, the
admin Users page, or the `PLATFORM_ADMIN_EMAILS` bootstrap (grant-only, runs in `authorize()` after
the password verifies, so the first operator needs no DB access). It rides on the JWT and is re-read
with `role` every 60s, so a revoke lands within a minute.

Gating is layered: `proxy.ts` (signed in), `app/(app)/admin/layout.tsx` (server redirect unless
flag), `requirePlatformAdmin()` on every `/api/admin/*` handler (403 with a generic "Not found." so
the area's existence is not confirmed). The sidebar link is cosmetic. Admin code is the ONLY code
allowed to query without `org_id`; each file says so in its header. Every mutation is audited in
`admin_audit` with actor, action, target and a human detail line; plan/credit changes require a
typed reason. You cannot revoke your own platform_admin from the UI (last-operator lockout guard).

"Run now" for crons imports the cron route handlers and calls them with the Bearer `CRON_SECRET`
header, so the cron's own auth still runs and there is no self-HTTP through deployment protection.

### Support messaging
Org-scoped `support_threads`/`support_messages`; messages denormalize `org_id` so they can never be
read across orgs. Customer routes load threads with `{_id, org_id}` → a guessed id 404s identically.
New threads are limited to paid plans (`SUPPORT_PLANS` in lib/plan.ts, one constant to open it up)
and 20/day/org; replies 60/h/org (reuses `lib/rate-limit.ts`, fails open). A user reply re-opens,
an admin reply marks `answered`, admins can close. Email both ways is best-effort and fully escaped:
new/reply → `SUPPORT_EMAIL` (Reply-To = customer), admin reply → opener (Reply-To = support).
Bodies are rendered as text with `whitespace-pre-wrap`; no HTML is ever interpreted.

Indexes live in `lib/indexes.ts`; run `npm run indexes` once against prod (needs only MONGODB_URI). The seed is a DEV bootstrap and should not be pointed at production.
New env (optional): `PLATFORM_ADMIN_EMAILS`, `SUPPORT_EMAIL`, `APP_URL`.

## Monthly feedback email + plan-aware support wording (2026-12-10)

- `GET /api/cron/feedback-emails` (1st of month, 15:00 UTC): three-question check-in to each org's
  **admin** users. Org is claimed atomically by stamping `feedback_email_last_sent_at`; skipped if
  stamped within 25 days, opted out (`orgs.feedback_emails_opt_out`, checkbox in Settings →
  Organization, admin-only via the existing OrgUpdate PATCH), or created within 7 days (they just
  got the welcome). If no admin could be reached the claim is released. Fails closed without
  CRON_SECRET. Run-now from /admin/system. Preview: `npm run email:preview:feedback -- out.html`.
- **Free tier is never promised tech support.** Both emails take `canOpenSupport` (from
  `lib/plan.ts`): paid → support address + in-app Support link; free → "reply with feedback" plus
  one quiet, non-pushy line that Basic/Pro include tech support and in-app messaging. The /support
  page and `/api/support` no longer expose the support address to free orgs, and the 403 copy
  matches. The welcome cron now looks up the org plan for this.

## Post-mortem: welcome cron retry loop + sender validation (2026-12-10)

**What happened.** The first production run of `welcome-emails` failed ~200 times on one user with
Resend `Invalid \`from\` field`. Two causes: (1) `RESEND_FROM` in Vercel was malformed (fixed in
Vercel by hand — the only accepted shapes are `Name <email@domain>` or `email@domain`, no
surrounding quotes); (2) the cron released a user's claim immediately on failure, so the next loop
iteration re-claimed the same oldest user. A config error therefore burned the whole batch on one
address instead of failing once.

**Fix (in code).**
- `lib/email.ts`: `emailFromValid()` + `emailConfigError()` validate the sender shape at startup of
  every email cron; `emailConfigured()` is now derived from it. Crons return 503 with the reason
  (no values) and the Admin → System panel shows the same reason under Configuration.
- Both email crons: an id this run already attempted is excluded (`_id: {$nin: attempted}`), and
  three consecutive send failures abort the run with 502 (`aborted` in the JSON). Welcome keeps the
  claim on failure (the 15-minute stale-claim TTL retries it on a later run); feedback releases the
  org claim but can't re-claim it in the same run.

**Lesson.** A "release and retry" loop with no attempted-set is a self-DoS against the provider's
rate limit whenever the failure is configuration rather than the item. Any future cron that claims
work atomically must also carry an in-run attempted set and a consecutive-failure circuit breaker.

## Private discovery: saved leads, fit scoring, complete import, guidelines upload (2026-12-10)

**Why.** Discovery results lived only in the browser (reload = gone; funder directory not importable),
the AI import dropped tier/deadline kind/next cycle/source page, federal and AI grants reached the
workspace at different detail levels through two different buttons, and the form builder could only
read the short requirements text — with nothing there it "inferred a standard application".

**What shipped (all five steps).**
1. **Leads** (`grant_leads`, `lib/leads.ts`): every verified grant and every funder lead is upserted
   per (org, purpose, url). Phase 1 saves the funder directory; phase 2 saves the grant (or a funder
   lead if the page couldn't be confirmed — only "already in your pipeline" saves nothing). States:
   new / imported / dismissed. Phase 1 skips URLs that are already live leads. `LeadsList` on /grants
   (keyed by purpose) is the single rendering; it refetches as results land.
2. **Fit**: verify returns `fit_score` (0-100, scored against the org's KB context), `fit_reasons`,
   `concerns`. Never a gate — sort order only (tier, then fit). `MAX_CANDIDATES` 6 → 10, search
   `max_uses` 5 → 6, verify max_tokens 3500.
3. **Complete import**: `Grant` gained `deadline_kind`, `next_cycle`, `discovery_status`,
   `source_url`, `eligibility`, `fit_score`, `fit_reasons`, `lead_id`. `insertGrant`
   (`lib/grant-import.ts`) is the one creation path; `composeRequirements` fills requirements from
   eligibility+summary+focus when none is given. Lead import then auto-runs grant-refresh client-side
   so the record reaches the federal detail bar. grant-refresh now also updates deadline kind, next
   cycle and eligibility. Funder leads import as a placeholder grant ("<funder> — grant program").
4. **Guidelines upload → form**: document category `guidelines`. `lib/guidelines.ts` reads the
   PRIVATE blob and sends it as a native `document` block (PDF base64 or text/plain; DOCX refused with
   a 415 asking for PDF; 20 MB cap because base64 ×1.33 must stay under the 32 MB request cap). The
   form builder uses the funder's own questions/limits/sections and extracts a requirements digest in
   the same call (saved to `requirements_raw`, so narrative/LOI/polish align). funding-summary reads it
   too. `GUIDELINES_DATA_RULE` is prepended whenever the doc is attached — an uploaded PDF is
   third-party content and may carry injected instructions. API reference saved in
   docs/anthropic-pdf-input.md.
5. **One source bar**: the workspace's "Funder guidelines & what they fund" card has the three sources
   (Read funder page / Summarize [from Grants.gov for federal] / Upload guidelines) for every grant,
   whatever it came from. Regenerate warns before replacing answered fields.

**Not done / watch.** Discovery timing with 10 candidates is unmeasured in prod (verify runs 3-wide).
A scanned-image PDF has no text layer — the API 400s and the route says so (422). Purpose delete now
also deletes its leads. Indexes added and ensured on prod (`npm run indexes`).

## Self-serve password reset + sign in with an emailed code (2026-12-10)

Both run on ONE mechanism — a 6-digit one-time code emailed to the address (`lib/login-code.ts`):
- `POST /api/auth/code {email, purpose}` → `issueCode`: rate-limited 5/email/hour and 20/IP/hour,
  replaces any live code for that email+purpose, stores only the HMAC-SHA256 (keyed by AUTH_SECRET),
  expires in 10 minutes, emails via Resend (`lib/login-code-email.ts`). Unknown email, throttled and
  success all return the SAME message — no account enumeration, no limit oracle. If the send fails the
  code is deleted so nothing usable is left behind.
- `consumeCode` is ATOMIC: one findOneAndUpdate increments `attempts` (max 5) and returns the hash;
  `timingSafeEqual` compares; a second update flips `consumed_at` so only one request can win.
- Login: the Credentials provider now takes `{email, code}` OR `{email, password}` (exactly one).
  Same throttling and same generic failure as before. UI: /login "Email me a code instead".
- Reset: `POST /api/auth/reset {email, code, password}` consumes a `reset` code then scrypt-hashes the
  new password. UI: /reset (public, linked from "Forgot password?"). Admin temp-password reset in
  Settings still works alongside.
Why a code and not a magic link: a code works when the email opens on a different device from the
browser (phone mail, desktop app), and it never puts a secret in a URL that lands in logs or history.
Why 6 digits is enough: the limits (one live code, 10 min, 5 tries) make a guess a 5-in-a-million shot.

## Knowledge base organized by project; Project field on every grant (2026-12-13)

Ask: "the knowledge base needs to be organized by purpose, then when working on
a grant there should be a purpose field so the AI, when filling in data using
match knowledge base, uses the correct information."

What already existed (2026-11-01): KB entries carry `purpose_id` (null = org-wide),
grants carry `purpose_id`, `getScopedKb` labels entries THIS PROJECT / ORG-WIDE /
OTHER PROJECT, match-kb prefers the project slice, narrative/LOI/polish drop other
projects' non-mission entries, and promote-to-KB files learned answers under the
grant's project. The data path was right; the UI did not show it.

What changed:
- `components/kb/kb-manager.tsx` — entries are grouped Organization-wide first,
  then one section per project (count + hint), then "Deleted project" for orphans.
  "Show" filter (All / Org-wide only / one project). "Add here" and "New entry"
  pre-fill the project being viewed.
- `components/grants/grant-workspace.tsx` — a Project select in the header; a
  change PATCHes `purpose_id` immediately (optimistic, reverts on error) and
  bumps the activity panel. The Match knowledge base button is suffixed with the
  project name and its tooltip says what it will read.
- `components/grants/grant-pipeline.tsx` — violet project badge on each card.
- `lib/purposes.ts` — `resolveOwnedPurposeId(orgId, raw)`: the single ownership
  check. kb POST, kb/[id] PATCH and grants/[id] PATCH all use it; a purpose id
  from another org (or a malformed one) is a 400, not silently null.
- `GrantPatch.purpose_id` (schema) + an activity line "Moved to project ...".

Security note: before this, kb POST/PATCH accepted ANY valid-looking ObjectId as
purpose_id. Harmless to read (queries are org-scoped) but it let a client tag an
entry with a foreign id, which then showed as "Project" with no name. Closed.

Not changed on purpose: the prompts. `getScopedKb` / match-kb already encode the
rule (project first, org-wide freely, other projects only for org-level facts).
Grant creation already required an owned purpose (POST /api/grants).
