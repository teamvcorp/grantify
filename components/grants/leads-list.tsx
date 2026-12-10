'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/catalyst/badge'
import {
  ExternalLink,
  Loader2,
  Plus,
  Check,
  EyeOff,
  RotateCcw,
  RefreshCw,
  ArrowRight,
} from 'lucide-react'
import { funderColor, readApiJson } from '@/lib/ui'

/**
 * The saved LEADS for one purpose — every grant the verifier confirmed and
 * every funder the search turned up, across every run. This is the list the
 * user decides from: Import (into the pipeline), Dismiss (hide), Re-check
 * (re-read the page), Restore.
 *
 * Import does TWO things so an AI-discovered grant lands at the same level of
 * detail a federal record has: it creates the grant with everything the
 * verifier found, then immediately runs "Refresh from source" on it to read
 * the funder's page for requirements. The user sees that happen inline.
 */

export interface Lead {
  id: string
  purpose_id: string
  kind: 'grant' | 'funder'
  name: string
  funder: string
  funder_type: 'federal' | 'foundation' | 'state' | 'corporate' | 'other'
  url: string
  amount_min: number | null
  amount_max: number | null
  deadline_kind: 'fixed' | 'rolling' | 'annual' | 'unknown'
  deadline: string | null
  next_cycle: string | null
  eligibility: string
  summary: string
  focus: string
  cycle: string
  tier: 'open' | 'recurring' | 'unconfirmed' | null
  tier_note: string
  fit_score: number | null
  fit_reasons: string[]
  concerns: string[]
  state: 'new' | 'imported' | 'dismissed'
  grant_id: string | null
  found_at: string
  verified_at: string | null
}

type Filter = 'new' | 'open' | 'recurring' | 'unconfirmed' | 'funders' | 'imported' | 'dismissed'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'new', label: 'To review' },
  { key: 'open', label: 'Open now' },
  { key: 'recurring', label: 'Annual' },
  { key: 'unconfirmed', label: 'Needs checking' },
  { key: 'funders', label: 'Funders' },
  { key: 'imported', label: 'Imported' },
  { key: 'dismissed', label: 'Dismissed' },
]

function formatDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function formatAmount(min: number | null, max: number | null): string {
  const fmt = (n: number) => `$${n.toLocaleString()}`
  if (min != null && max != null && (min || max)) return `${fmt(min)} – ${fmt(max)}`
  if (max) return `up to ${fmt(max)}`
  if (min) return `from ${fmt(min)}`
  return 'Amount varies'
}

/** Fit as a small coloured pill; the number is what the user scans down a long list. */
function FitPill({ score }: { score: number | null }) {
  if (score == null) return null
  const tone =
    score >= 85
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
      : score >= 60
        ? 'bg-sky-500/15 text-sky-700 dark:text-sky-400'
        : score >= 35
          ? 'bg-amber-400/20 text-amber-700 dark:text-amber-400'
          : 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-400'
  return (
    <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${tone}`}>
      Fit {score}/100
    </span>
  )
}

export function LeadsList({
  purposeId,
  refreshKey,
  onImported,
}: {
  purposeId: string
  /** Bump to refetch (the discovery runner does this as results land). */
  refreshKey: number
  onImported?: () => void
}) {
  const [leads, setLeads] = useState<Lead[] | null>(null)
  const [filter, setFilter] = useState<Filter>('new')
  const [busy, setBusy] = useState<Record<string, string>>({}) // id → what's happening
  const [notes, setNotes] = useState<Record<string, string>>({}) // id → inline result
  const [error, setError] = useState<string | null>(null)

  /** Manual refresh (after a re-check that returned no lead). */
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/leads?purpose_id=${encodeURIComponent(purposeId)}`)
      const data = await readApiJson<{ leads: Lead[] }>(res, 'Leads')
      setLeads(data.leads)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load leads.')
    }
  }, [purposeId])

  // Fetch-on-mount and on every `refreshKey` bump. State is set only in the
  // promise callbacks, and a stale response is ignored after purpose change.
  // The parent also keys this component by purpose, so switching purpose
  // mounts a fresh list rather than showing the old one while loading.
  useEffect(() => {
    if (!purposeId) return
    let cancelled = false
    fetch(`/api/leads?purpose_id=${encodeURIComponent(purposeId)}`)
      .then((res) => readApiJson<{ leads: Lead[] }>(res, 'Leads'))
      .then((data) => {
        if (!cancelled) setLeads(data.leads)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load leads.')
      })
    return () => {
      cancelled = true
    }
  }, [purposeId, refreshKey])

  function setBusyFor(id: string, what: string | null) {
    setBusy((b) => {
      const next = { ...b }
      if (what) next[id] = what
      else delete next[id]
      return next
    })
  }
  function note(id: string, text: string) {
    setNotes((n) => ({ ...n, [id]: text }))
  }

  async function importLead(lead: Lead) {
    setBusyFor(lead.id, 'Importing…')
    setError(null)
    try {
      const res = await fetch(`/api/leads/${lead.id}/import`, { method: 'POST' })
      const data = await readApiJson<{ grant: { id: string }; lead: Lead; duplicate?: boolean }>(res, 'Import')
      setLeads((prev) => prev?.map((l) => (l.id === lead.id ? data.lead : l)) ?? prev)
      onImported?.()

      // Step two: read the funder's page so requirements, deadline kind and
      // eligibility are current — the same detail bar a federal import gets.
      setBusyFor(lead.id, 'Reading the funder’s page for requirements…')
      try {
        const r = await fetch('/api/ai/grant-refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grant_id: data.grant.id }),
        })
        const rd = await readApiJson<{ updated?: boolean; changed?: string[]; reason?: string }>(r, 'Refresh')
        note(
          lead.id,
          rd.updated
            ? `Imported and updated from the funder’s page: ${(rd.changed ?? []).join(', ')}.`
            : `Imported. ${rd.reason ?? 'The page added nothing new.'}`
        )
      } catch (err) {
        // The import succeeded; only the enrichment failed. Say so plainly.
        note(lead.id, `Imported. Could not read the funder’s page just now${err instanceof Error ? `: ${err.message}` : '.'}`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.')
    } finally {
      setBusyFor(lead.id, null)
    }
  }

  async function setState(lead: Lead, state: 'new' | 'dismissed') {
    setBusyFor(lead.id, state === 'dismissed' ? 'Dismissing…' : 'Restoring…')
    setError(null)
    try {
      const res = await fetch(`/api/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
      })
      const data = await readApiJson<{ lead: Lead }>(res, 'Update')
      setLeads((prev) => prev?.map((l) => (l.id === lead.id ? data.lead : l)) ?? prev)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.')
    } finally {
      setBusyFor(lead.id, null)
    }
  }

  /** Re-open the page and refresh the lead's facts (same verifier as discovery). */
  async function recheck(lead: Lead) {
    setBusyFor(lead.id, 'Re-reading the page…')
    setError(null)
    try {
      const res = await fetch('/api/ai/discover/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose_id: purposeId,
          candidate: { name: lead.name, funder: lead.funder, url: lead.url },
        }),
      })
      const data = await readApiJson<{ verified: boolean; reason?: string; lead?: Lead | null }>(res, 'Re-check')
      if (data.lead) {
        const fresh = data.lead
        setLeads((prev) => prev?.map((l) => (l.id === lead.id ? fresh : l)) ?? prev)
      }
      note(lead.id, data.verified ? 'Re-checked just now.' : `Could not confirm: ${data.reason ?? 'unknown'}.`)
      if (!data.lead) await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Re-check failed.')
    } finally {
      setBusyFor(lead.id, null)
    }
  }

  if (!purposeId) return null

  const all = leads ?? []
  const counts: Record<Filter, number> = {
    new: all.filter((l) => l.state === 'new').length,
    open: all.filter((l) => l.state === 'new' && l.tier === 'open').length,
    recurring: all.filter((l) => l.state === 'new' && l.tier === 'recurring').length,
    unconfirmed: all.filter((l) => l.state === 'new' && l.tier === 'unconfirmed').length,
    funders: all.filter((l) => l.state === 'new' && l.kind === 'funder').length,
    imported: all.filter((l) => l.state === 'imported').length,
    dismissed: all.filter((l) => l.state === 'dismissed').length,
  }
  const shown = all.filter((l) => {
    switch (filter) {
      case 'new':
        return l.state === 'new'
      case 'imported':
      case 'dismissed':
        return l.state === filter
      case 'funders':
        return l.state === 'new' && l.kind === 'funder'
      default:
        return l.state === 'new' && l.tier === filter
    }
  })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-medium">Leads for this purpose</h3>
          <p className="text-sm text-muted-foreground">
            Everything discovery has found, saved across runs. Import what fits, dismiss what
            doesn&apos;t, re-check anything that has aged.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={`rounded-md border px-2.5 py-1 text-xs ${
              filter === f.key
                ? 'border-foreground/30 bg-foreground/5 font-medium'
                : 'text-muted-foreground hover:bg-foreground/5'
            }`}
          >
            {f.label} <span className="opacity-60">{counts[f.key]}</span>
          </button>
        ))}
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {leads === null && <p className="text-sm text-muted-foreground">Loading leads…</p>}
      {leads !== null && shown.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {all.length === 0
            ? 'No leads yet — run Discover with AI above.'
            : 'Nothing in this view.'}
        </p>
      )}

      <div className="space-y-3">
        {shown.map((l) => {
          const working = busy[l.id]
          const isGrant = l.kind === 'grant'
          return (
            <Card key={l.id}>
              <CardContent className="flex items-start justify-between gap-4 py-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={l.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium hover:underline"
                    >
                      {isGrant ? l.name : l.funder}
                      <ExternalLink className="ml-1 inline h-3 w-3 align-baseline" />
                    </a>
                    <Badge color={funderColor(l.funder_type)} className="capitalize">
                      {l.funder_type}
                    </Badge>
                    {isGrant ? (
                      l.tier === 'recurring' ? (
                        <Badge color="amber">Annual — between cycles</Badge>
                      ) : l.tier === 'unconfirmed' ? (
                        <Badge color="zinc">Needs checking</Badge>
                      ) : (
                        <Badge color="emerald">Open now</Badge>
                      )
                    ) : (
                      <Badge color="purple">Funder to check</Badge>
                    )}
                    {l.deadline_kind === 'rolling' && <Badge color="sky">Rolling</Badge>}
                    <FitPill score={l.fit_score} />
                  </div>

                  {isGrant ? (
                    <>
                      <p className="text-sm text-muted-foreground">
                        {l.funder} · {formatAmount(l.amount_min, l.amount_max)} ·{' '}
                        {l.deadline_kind === 'rolling'
                          ? 'Rolling / year-round'
                          : l.deadline
                            ? `Closes ${formatDate(l.deadline)}`
                            : l.deadline_kind === 'annual'
                              ? 'Annual program'
                              : 'Deadline not posted'}
                      </p>
                      {l.summary && <p className="text-sm">{l.summary}</p>}
                      {l.tier_note && <p className="text-xs text-muted-foreground">{l.tier_note}</p>}
                      {l.fit_reasons.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                          <span className="font-medium">Why it fits:</span> {l.fit_reasons.join(' · ')}
                        </p>
                      )}
                      {l.concerns.length > 0 && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          <span className="font-medium">Watch out:</span> {l.concerns.join(' · ')}
                        </p>
                      )}
                      {l.eligibility ? (
                        <p className="text-xs text-muted-foreground">
                          <span className="font-medium">Eligibility:</span> {l.eligibility}
                        </p>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Eligibility not stated — check the funder&apos;s page.
                        </p>
                      )}
                    </>
                  ) : (
                    <>
                      {l.focus && <p className="text-sm text-muted-foreground">{l.focus}</p>}
                      {l.cycle && (
                        <p className="text-xs text-muted-foreground">
                          <span className="font-medium">Cycle:</span> {l.cycle}
                        </p>
                      )}
                      {l.tier_note && <p className="text-xs text-muted-foreground">{l.tier_note}</p>}
                    </>
                  )}

                  <p className="text-xs text-muted-foreground">
                    Found {formatDate(l.found_at)}
                    {l.verified_at ? ` · verified ${formatDate(l.verified_at)}` : ''}
                  </p>
                  {working && (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> {working}
                    </p>
                  )}
                  {!working && notes[l.id] && (
                    <p className="text-xs text-muted-foreground">{notes[l.id]}</p>
                  )}
                  {l.state === 'imported' && l.grant_id && (
                    <Link
                      href={`/grants/${l.grant_id}`}
                      className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                    >
                      Open in workspace <ArrowRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>

                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  {l.state === 'new' && (
                    <Button size="sm" variant="outline" disabled={Boolean(working)} onClick={() => importLead(l)}>
                      {working?.startsWith('Import') || working?.startsWith('Reading') ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      {isGrant ? 'Import' : 'Track funder'}
                    </Button>
                  )}
                  {l.state === 'imported' && (
                    <Button size="sm" variant="secondary" disabled>
                      <Check className="h-3.5 w-3.5" /> Imported
                    </Button>
                  )}
                  {l.state !== 'imported' && (
                    <Button size="sm" variant="ghost" disabled={Boolean(working)} onClick={() => recheck(l)}>
                      <RefreshCw className="h-3.5 w-3.5" /> Re-check
                    </Button>
                  )}
                  {l.state === 'new' && (
                    <Button size="sm" variant="ghost" disabled={Boolean(working)} onClick={() => setState(l, 'dismissed')}>
                      <EyeOff className="h-3.5 w-3.5" /> Dismiss
                    </Button>
                  )}
                  {l.state === 'dismissed' && (
                    <Button size="sm" variant="ghost" disabled={Boolean(working)} onClick={() => setState(l, 'new')}>
                      <RotateCcw className="h-3.5 w-3.5" /> Restore
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
