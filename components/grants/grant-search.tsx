'use client'

import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/catalyst/badge'
import { Select } from '@/components/catalyst/select'
import { Search, Loader2, ExternalLink, Sparkles, Plus, Check } from 'lucide-react'
import { LeadsList } from '@/components/grants/leads-list'
import {
  GRANTS_GOV_CATEGORIES,
  GRANTS_GOV_ELIGIBILITIES,
  DEFAULT_ELIGIBILITY,
} from '@/lib/grantsgov-codes'

interface SearchResult {
  grantsgov_id: string
  number: string
  name: string
  funder: string
  funder_type: 'federal'
  status: string
  open_date: string | null
  deadline_full: string | null
  url: string
}

interface PurposeOption {
  id: string
  name: string
}


/** Exactly what was sent for one federal search, so paging can replay it. */
interface FederalQuery {
  purpose_id?: string
  keyword?: string
  eligibilities?: string
  fundingCategories?: string
}

/** What the server actually ran — echoed back so the refinement is visible. */
interface AppliedQuery {
  keyword: string
  fundingCategories: string | null
  eligibilities: string | null
  notes: string[]
  /** The keyword actually used after the relaxation ladder ran. */
  resolved_keyword?: string
  /** True when the page was re-ranked client-side (Grants.gov has no relevance sort). */
  ranked?: boolean
  /** Offered, not applied — forcing a category collapses results. See the route. */
  suggested_category: string | null
  suggested_category_label: string | null
}

/** Grants.gov page size — must match the offset math used for pagination. */
const ROWS = 25

function formatDate(value: string | null): string {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function GrantSearch({ onImported }: { onImported?: () => void }) {
  // Shared: which purpose imports/discovery target.
  const [purposes, setPurposes] = useState<PurposeOption[] | null>(null)
  const [purposeId, setPurposeId] = useState('')

  // Per-result import tracking (keys: grantsgov_id for federal, url for AI).
  const [importingKey, setImportingKey] = useState<string | null>(null)
  const [importedKeys, setImportedKeys] = useState<Set<string>>(new Set())
  const [importError, setImportError] = useState<string | null>(null)

  // Federal (Grants.gov) search.
  const [keyword, setKeyword] = useState('')
  // Single-valued by API constraint — Grants.gov returns ZERO for a comma list.
  const [eligibility, setEligibility] = useState(DEFAULT_ELIGIBILITY)
  const [category, setCategory] = useState('') // '' = derive from the purpose
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<SearchResult[] | null>(null)
  const [hitCount, setHitCount] = useState(0)
  // What the server actually ran, so the refinement is visible rather than magic.
  const [applied, setApplied] = useState<AppliedQuery | null>(null)
  // Server says these results only exist because the query was broadened and
  // none of them actually match the purpose.
  const [lowConfidence, setLowConfidence] = useState(false)
  // 0-based page and the exact query that produced the current results, so
  // Prev/Next re-run the same search regardless of later edits to the controls.
  const [page, setPage] = useState(0)
  const [submittedQuery, setSubmittedQuery] = useState<FederalQuery | null>(null)

  // AI (Claude) discovery. Results are SAVED server-side as leads; the list
  // below re-reads them whenever `leadsKey` changes, so verified grants and
  // funders appear as they land and survive a reload.
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [aiFound, setAiFound] = useState(0)
  const [aiExcluded, setAiExcluded] = useState(0)
  // Verification progress, so a multi-minute run isn't a blank spinner.
  const [aiProgress, setAiProgress] = useState<{ done: number; total: number } | null>(null)
  const [leadsKey, setLeadsKey] = useState(0)
  const bumpLeads = () => setLeadsKey((k) => k + 1)

  useEffect(() => {
    fetch('/api/purposes')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setPurposes(d.purposes))
      .catch(() => setPurposes([]))
  }, [])

  async function importGrant(key: string, payload: Record<string, unknown>) {
    if (!purposeId) return
    setImportError(null)
    setImportingKey(key)
    try {
      const res = await fetch('/api/grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, purpose_id: purposeId }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d.error || 'Import failed.')
      }
      setImportedKeys((s) => new Set(s).add(key))
      onImported?.()
    } catch (err) {
      // Never swallow this. A silent failure is indistinguishable from a dead
      // button, which is exactly how this surfaced as a bug report.
      setImportError(err instanceof Error ? err.message : 'Import failed.')
    } finally {
      setImportingKey(null)
    }
  }

  // Run one page of the federal search. `pageArg` is 0-based; the offset sent to
  // Grants.gov is pageArg * ROWS (startRecordNum). `q` is the frozen query so
  // paging can't drift when the controls are edited mid-browse.
  async function doSearch(pageArg: number, q: FederalQuery) {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/grants/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...q,
          rows: ROWS,
          startRecordNum: pageArg * ROWS,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Search failed.')
      setResults(data.results)
      setHitCount(data.hitCount)
      setApplied(data.applied ?? null)
      setLowConfidence(Boolean(data.low_confidence))
      setPage(pageArg)
      // The server may have BROADENED the keyword (relaxation ladder). Pin the
      // resolved one so Prev/Next replay this exact search instead of
      // re-relaxing from scratch on every page.
      const resolved: string | undefined = data.applied?.resolved_keyword
      if (resolved && resolved !== q.keyword) {
        setSubmittedQuery({ ...q, keyword: resolved })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.')
      setResults(null)
      setApplied(null)
      setLowConfidence(false)
    } finally {
      setLoading(false)
    }
  }

  function runSearch(e: React.FormEvent) {
    e.preventDefault()
    // The purpose drives the query; the keyword box is an optional override and
    // the two filters are single-valued (a comma makes Grants.gov return zero).
    const q: FederalQuery = {
      purpose_id: purposeId || undefined,
      keyword: keyword.trim() || undefined,
      eligibilities: eligibility || undefined,
      fundingCategories: category || undefined,
    }
    setSubmittedQuery(q)
    void doSearch(0, q) // a new search always starts on the first page
  }

  /** Apply the server's suggested category as a one-click narrowing. */
  function narrowToCategory(code: string) {
    const q: FederalQuery = { ...(submittedQuery ?? {}), fundingCategories: code }
    setCategory(code)
    setSubmittedQuery(q)
    void doSearch(0, q)
  }

  /**
   * Discovery runs in TWO phases so results arrive one at a time.
   *
   * Phase 1 is a fast search-only shortlist. Phase 2 verifies each candidate in
   * its own short request, and every verified grant is appended to the list the
   * moment it lands. Previously this was a single request that verified all six
   * inline — it exceeded Vercel's 300s cap, the platform killed it, and the run
   * returned NOTHING. Now a failure costs one candidate, not the whole run.
   */
  async function runDiscovery() {
    if (!purposeId) return
    setAiLoading(true)
    setAiError(null)
    setAiFound(0)
    setAiExcluded(0)
    setAiProgress(null)

    // Read as text first: a platform 5xx (e.g. timeout) returns a non-JSON body,
    // which res.json() would choke on with a confusing parse error.
    async function readJson(res: Response) {
      const text = await res.text()
      try {
        return text ? JSON.parse(text) : null
      } catch {
        return null
      }
    }

    try {
      // PHASE 1 — shortlist.
      const res = await fetch('/api/ai/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose_id: purposeId }),
      })
      const data: {
        error?: string
        candidates?: { name: string; funder: string; url: string }[]
        skipped_count?: number
        already_leads?: number
        funders?: unknown[]
      } | null = await readJson(res)

      if (!res.ok || !data) {
        throw new Error(
          data?.error ||
            `Search failed (HTTP ${res.status})${res.status === 504 ? ' — the request timed out.' : ''}.`
        )
      }

      // The funder directory is saved as leads by the server — show it now.
      bumpLeads()
      const candidates = data.candidates ?? []
      // Seed the excluded count with what phase 1 already dropped (duplicates
      // of grants you've imported). Workers increment it from here.
      setAiExcluded(data.skipped_count ?? 0)
      // A directory with no specific candidates is still a useful result.
      if (candidates.length === 0) return

      // PHASE 2 — verify candidates CONCURRENTLY, rendering each as it lands.
      // Each verification is an independent short request, so running them in
      // parallel turns ~6 x 5s of dead time into roughly one round trip. The
      // cap keeps us from hammering the API (and from burning the whole credit
      // balance at once if a purpose ever yields many candidates).
      const CONCURRENCY = 3
      let nextIndex = 0
      setAiProgress({ done: 0, total: candidates.length })

      async function verifyWorker() {
        for (;;) {
          const i = nextIndex++
          if (i >= candidates.length) return
          try {
            const vres = await fetch('/api/ai/discover/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ purpose_id: purposeId, candidate: candidates[i] }),
            })
            const vdata: { verified?: boolean; reason?: string } | null = await readJson(vres)
            if (vres.ok && vdata?.verified) {
              setAiFound((n) => n + 1)
            } else if (vdata?.reason === 'already in your pipeline') {
              setAiExcluded((n) => n + 1)
            }
            // Either way the server saved what it learned as a lead (a page
            // that refused to load becomes a funder-to-check), so just re-read.
            bumpLeads()
          } catch {
            // One candidate failing must never abort the rest of the run.
          }
          // Functional update: workers finish out of order, so never compute
          // progress from a captured value.
          setAiProgress((p) => ({
            done: (p?.done ?? 0) + 1,
            total: candidates.length,
          }))
        }
      }

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, verifyWorker)
      )
    } catch (err) {
      // Keep whatever already arrived — partial results are the whole point.
      setAiError(err instanceof Error ? err.message : 'Discovery failed.')
    } finally {
      setAiLoading(false)
      setAiProgress(null)
    }
  }

  const noPurposes = purposes !== null && purposes.length === 0

  function ImportButton({ k, onClick }: { k: string; onClick: () => void }) {
    const done = importedKeys.has(k)
    // A grant has to be imported INTO a purpose, so with none selected the
    // button must stay disabled. Say why ON the button: a tooltip alone reads
    // as a dead control (and never appears at all on touch).
    const needsPurpose = !purposeId
    return (
      <Button
        variant={done ? 'secondary' : 'outline'}
        size="sm"
        disabled={needsPurpose || importingKey === k || done}
        onClick={onClick}
        title={needsPurpose ? 'Choose a purpose at the top of the page first' : undefined}
      >
        {importingKey === k ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : done ? (
          <Check className="h-3.5 w-3.5" />
        ) : (
          <Plus className="h-3.5 w-3.5" />
        )}
        {done ? 'Imported' : needsPurpose ? 'Pick a purpose' : 'Import'}
      </Button>
    )
  }

  return (
    <div className="space-y-8">
      {/* The purpose drives the federal query AND is the import/discovery target. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Purpose:</span>
        <Select
          value={purposeId}
          onChange={(e) => setPurposeId(e.target.value)}
          disabled={!purposes || noPurposes}
          aria-label="Purpose"
          className="sm:w-72"
        >
          <option value="">
            {noPurposes ? 'No purposes — create one first' : 'Select a purpose…'}
          </option>
          {purposes?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>

      {/* Federal search */}
      <section className="space-y-4">
        <form onSubmit={runSearch} className="space-y-3">
          <div className="flex gap-2">
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={
                purposeId
                  ? 'Optional — overrides the purpose’s focus areas'
                  : 'Search federal grants (e.g. affordable housing, education equity)'
              }
              className="max-w-xl"
            />
            <Button type="submit" disabled={loading}>
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              Search
            </Button>
          </div>

          {/* Both filters are SINGLE-valued: Grants.gov returns zero results for
              a comma-separated list, so these are dropdowns, not multi-selects. */}
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={eligibility}
              onChange={(e) => setEligibility(e.target.value)}
              aria-label="Eligibility"
              className="sm:w-80"
            >
              <option value="">Any eligibility</option>
              {Object.entries(GRANTS_GOV_ELIGIBILITIES).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
            <Select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Funding category"
              className="sm:w-72"
            >
              <option value="">
                {purposeId ? 'Category: from purpose' : 'Any category'}
              </option>
              {Object.entries(GRANTS_GOV_CATEGORIES).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
        </form>

        {error && <p className="text-sm text-destructive">{error}</p>}

        {/* Show WHY these results came back — the query is derived, not typed. */}
        {applied && applied.notes.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>Refined by purpose — {applied.notes.join(' · ')}</span>
            {applied.suggested_category && !applied.fundingCategories && (
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => narrowToCategory(applied.suggested_category!)}
              >
                Narrow to {applied.suggested_category_label}
              </Button>
            )}
          </div>
        )}

        {lowConfidence && (
          <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
            <strong className="font-medium">No strong federal matches.</strong> We broadened the
            search and still found nothing that fits this purpose, so federal funding for this
            project looks unlikely. Try <strong className="font-medium">AI discovery</strong> below
            — foundation and corporate funders are usually the better fit for niche or local
            programs.
          </p>
        )}

        {/* Tell them BEFORE they reach for a disabled button. A grant is always
            imported into a purpose, and federal search no longer requires one
            to run, so results can legitimately appear with nothing to import into. */}
        {results && results.length > 0 && !purposeId && (
          <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
            Choose a <strong className="font-medium">purpose</strong> at the top of the page to
            import any of these. Grants are tracked inside a purpose, so there&apos;s nowhere to
            put them until you pick one.
          </p>
        )}

        {importError && <p className="text-sm text-destructive">{importError}</p>}

        {results && results.length > 0 && (
          <p className="text-sm text-muted-foreground">
            {hitCount.toLocaleString()} matches on Grants.gov — showing{' '}
            {(page * ROWS + 1).toLocaleString()}–
            {(page * ROWS + results.length).toLocaleString()}.
          </p>
        )}

        <div className="space-y-3">
          {results?.map((r) => (
            <Card key={r.grantsgov_id}>
              <CardContent className="flex items-start justify-between gap-4 py-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={r.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium hover:underline"
                    >
                      {r.name}
                      <ExternalLink className="ml-1 inline h-3 w-3 align-baseline" />
                    </a>
                    <Badge color="blue">Federal</Badge>
                    <Badge color="zinc">{r.status}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {r.funder} · #{r.number}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Closes {formatDate(r.deadline_full)}
                  </p>
                </div>
                <ImportButton
                  k={r.grantsgov_id}
                  onClick={() =>
                    importGrant(r.grantsgov_id, {
                      name: r.name,
                      funder: r.funder,
                      funder_type: 'federal',
                      deadline_full: r.deadline_full,
                      url: r.url,
                      grantsgov_id: r.grantsgov_id,
                      discovered_by: 'ai',
                    })
                  }
                />
              </CardContent>
            </Card>
          ))}
        </div>

        {results && results.length > 0 && hitCount > ROWS && (
          <div className="flex items-center justify-between gap-4 pt-2">
            <Button
              variant="outline"
              size="sm"
              disabled={loading || page === 0}
              onClick={() => submittedQuery && doSearch(page - 1, submittedQuery)}
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Previous
            </Button>
            <span className="text-sm text-muted-foreground">
              Page {page + 1} of {Math.ceil(hitCount / ROWS).toLocaleString()}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={loading || (page + 1) * ROWS >= hitCount}
              onClick={() => submittedQuery && doSearch(page + 1, submittedQuery)}
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Next
            </Button>
          </div>
        )}

        {/* The low-confidence banner already explains an empty result set and
            says what to do next, so don't also show a bare "no matches". */}
        {results && results.length === 0 && !lowConfidence && (
          <p className="text-sm text-muted-foreground">No opportunities matched.</p>
        )}
      </section>

      {/* AI discovery */}
      <section className="space-y-4 border-t pt-8">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <Sparkles className="h-4 w-4" /> AI discovery
          </h2>
          <p className="text-sm text-muted-foreground">
            Uses Claude to find foundation, state, corporate, and other private grants Grants.gov
            doesn&apos;t list. Each result is <strong>opened and verified on its real funder page</strong>,
            scored for fit against your organization&apos;s profile, and saved as a lead below —
            so every run adds to the list and nothing is lost on reload.
          </p>
        </div>

        <Button onClick={runDiscovery} disabled={!purposeId || aiLoading}>
          {aiLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          Discover with AI
        </Button>

        {aiLoading && (
          <p className="text-sm text-muted-foreground">
            {aiProgress
              ? `Opening funder pages and verifying — ${aiProgress.done} of ${aiProgress.total} checked. Matches appear below as they’re confirmed.`
              : 'Searching for candidate funders…'}
          </p>
        )}
        {/* Partial results survive a failure, so show both together. */}
        {aiError && (
          <p className="text-sm text-destructive">
            {aiError}
            {aiFound > 0 ? ' Matches already verified are saved below.' : ''}
          </p>
        )}
        {!aiLoading && !aiError && aiProgress === null && (aiFound > 0 || aiExcluded > 0) && (
          <p className="text-sm text-muted-foreground">
            Last run: {aiFound} verified {aiFound === 1 ? 'match' : 'matches'}
            {aiExcluded > 0 && ` — ${aiExcluded} already in your pipeline`}.
          </p>
        )}

        {/* THE LEADS LIST — every verified grant and funder for this purpose,
            saved server-side. Re-reads as `leadsKey` bumps during a run. */}
        <div className="border-t pt-6">
          <LeadsList key={purposeId} purposeId={purposeId} refreshKey={leadsKey} onImported={onImported} />
        </div>
      </section>
    </div>
  )
}
