'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/catalyst/badge'
import { Select } from '@/components/catalyst/select'
import { Progress } from '@/components/ui/progress'
import { sourceColor, readApiJson, STREAM_DONE } from '@/lib/ui'
import { escapeHtml as escHtml, isSafeImageDataUri } from '@/lib/html'
import {
  Sparkles,
  Wand2,
  FileText,
  Loader2,
  ArrowLeft,
  Printer,
  Mail,
  CheckCircle2,
  AlertTriangle,
  BookOpen,
  ExternalLink,
  RefreshCw,
  Upload,
} from 'lucide-react'
import { BudgetPanel } from '@/components/grants/budget-panel'
import { ActivityPanel } from '@/components/grants/activity-panel'
import { GrantDocumentsPanel } from '@/components/grants/grant-documents-panel'

interface Grant {
  id: string
  // The Purpose/project this grant funds. The AI form filler (match-kb),
  // narrative, LOI and polish all read the knowledge base THROUGH this id.
  purpose_id: string
  name: string
  funder: string
  funder_type: string
  amount_min: number
  amount_max: number
  status: string
  url: string
  requirements_raw: string
  deadline_loi: string | null
  deadline_full: string | null
  deadline_report: string | null
  discovered_by?: 'ai' | 'manual'
  grantsgov_id?: string | null
  // Discovery carry-over (see lib/types.ts Grant).
  deadline_kind?: 'fixed' | 'rolling' | 'annual' | 'unknown'
  next_cycle?: string | null
  discovery_status?: 'open' | 'recurring' | 'unconfirmed' | null
  eligibility?: string
  fit_score?: number | null
  fit_reasons?: string[]
}

interface GrantDoc {
  id: string
  name: string
  category: string
}

interface Field {
  id: string
  question: string
  type: string
  options: string[]
  answer: string
  source: string
  required: boolean
  section: string
  help_text: string
}

interface Form {
  id?: string
  fields: Field[]
  sections: string[]
  completed_pct: number
  narrative_draft: string
  loi_draft?: string
  generated_from?: 'guidelines' | 'requirements'
  source_document_name?: string
}

const SOURCE_LABEL: Record<string, string> = { ai: 'AI', kb: 'KB', team: 'edited', empty: '' }

/** Human "due in / overdue" label + tone for a YYYY-MM-DD (or ISO) date string. */
function dueLabel(dateStr: string): { text: string; tone: 'ok' | 'soon' | 'over' } | null {
  if (!dateStr) return null
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return null
  const days = Math.ceil((d.getTime() - Date.now()) / 86_400_000)
  if (days < 0) return { text: `overdue by ${-days} day${-days === 1 ? '' : 's'}`, tone: 'over' }
  if (days === 0) return { text: 'due today', tone: 'soon' }
  if (days <= 14) return { text: `in ${days} day${days === 1 ? '' : 's'}`, tone: 'soon' }
  return { text: `in ${days} days`, tone: 'ok' }
}

export function GrantWorkspace({ grantId }: { grantId: string }) {
  const [grant, setGrant] = useState<Grant | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [generating, setGenerating] = useState(false)
  const [matching, setMatching] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const [promoting, setPromoting] = useState(false)
  const [polishingId, setPolishingId] = useState<string | null>(null)

  const [narrative, setNarrative] = useState('')
  const [narrativeIncomplete, setNarrativeIncomplete] = useState(false)
  const [loi, setLoi] = useState('')
  const [generatingLoi, setGeneratingLoi] = useState(false)
  // Bumped after actions that write activity, to refresh the activity panel.
  const [activityKey, setActivityKey] = useState(0)
  const bumpActivity = () => setActivityKey((k) => k + 1)

  // Grant-scoped documents — used to attach a file to file-type fields, and to
  // find the funder's GUIDELINES upload (newest first, as the API returns them).
  const [grantDocs, setGrantDocs] = useState<GrantDoc[]>([])
  const guidelinesDoc = grantDocs.find((d) => d.category === 'guidelines') ?? null
  const guidelinesInput = useRef<HTMLInputElement>(null)
  const [uploadingGuidelines, setUploadingGuidelines] = useState(false)
  const [guidelinesNote, setGuidelinesNote] = useState<string | null>(null)

  // The org's projects, for the Project picker. Moving a grant changes which
  // knowledge-base entries the AI prefers, so the change is saved at once.
  const [purposes, setPurposes] = useState<{ id: string; name: string }[]>([])
  const [movingPurpose, setMovingPurpose] = useState(false)
  const purposeName = grant ? (purposes.find((p) => p.id === grant.purpose_id)?.name ?? null) : null

  async function moveToPurpose(purposeId: string) {
    if (!grant || !purposeId || purposeId === grant.purpose_id) return
    const previous = grant.purpose_id
    setMovingPurpose(true)
    setError(null)
    setGrant({ ...grant, purpose_id: purposeId })
    try {
      await patchGrant({ purpose_id: purposeId })
      bumpActivity()
    } catch (err) {
      setGrant((g) => (g ? { ...g, purpose_id: previous } : g))
      setError(err instanceof Error ? err.message : 'Could not move the grant.')
    } finally {
      setMovingPurpose(false)
    }
  }

  // Editable submission details (when due / where to submit).
  const [details, setDetails] = useState({
    url: '',
    deadline_loi: '',
    deadline_full: '',
    deadline_report: '',
  })
  const [refreshing, setRefreshing] = useState(false)
  const [refreshNote, setRefreshNote] = useState<string | null>(null)

  // "What they fund" — funder intent (stored in requirements_raw).
  const [fundingSummary, setFundingSummary] = useState('')
  const [summarizing, setSummarizing] = useState(false)

  // Org logo (data URI), shown on the exported application header.
  const [logoUrl, setLogoUrl] = useState('')

  /*
   * AUTOSAVE. Every edit is STAGED (a save closure keyed by what it edits) and
   * COMMITTED when the edit is finished — leaving a text box, or immediately
   * for a dropdown/date. Commits run one at a time through a promise chain so
   * saves reach the server in the order they were made. A failed save is put
   * back in `pending` so "Retry" (or the next commit) sends it again; nothing
   * is dropped silently. Previously the only way to save was a Save button,
   * and a failed save was ignored, so edits were easy to lose.
   *
   * Refs, not state, because these are bookkeeping mutated in event handlers;
   * `saveState` is the only part the UI renders.
   */
  const pending = useRef(new Map<string, () => Promise<void>>())
  const saveQueue = useRef<Promise<void>>(Promise.resolve())
  const inflight = useRef(0)
  const [saveState, setSaveState] = useState<'idle' | 'unsaved' | 'saving' | 'saved' | 'error'>(
    'idle'
  )

  /** Record the latest save for `key`; a newer edit to the same key replaces it. */
  function stage(key: string, run: () => Promise<void>) {
    pending.current.set(key, run)
    setSaveState((s) => (s === 'saving' || s === 'error' ? s : 'unsaved'))
  }

  /** Send the staged save for `key` (if any) after any saves already queued. */
  function commit(key: string): Promise<void> {
    const run = pending.current.get(key)
    if (!run) return saveQueue.current
    pending.current.delete(key)
    inflight.current++
    setSaveState('saving')
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        await run()
      } catch {
        // Keep it for retry — unless a newer edit to the same key was staged
        // meanwhile, which supersedes this one.
        if (!pending.current.has(key)) pending.current.set(key, run)
      } finally {
        inflight.current--
        if (inflight.current === 0) {
          setSaveState(pending.current.size > 0 ? 'error' : 'saved')
        }
      }
    })
    return saveQueue.current
  }

  /** Commit everything staged and wait. True when nothing is left unsaved. */
  async function flushSaves(): Promise<boolean> {
    for (const key of [...pending.current.keys()]) void commit(key)
    await saveQueue.current
    return pending.current.size === 0
  }

  /** Before an action that reads the saved form on the server. */
  async function saveFirst(): Promise<boolean> {
    if (await flushSaves()) return true
    setError('Some changes could not be saved. Use Retry (bottom right) before continuing.')
    return false
  }

  async function patchForm(body: Record<string, unknown>) {
    const res = await fetch(`/api/grants/${grantId}/form`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return readApiJson<{ ok: true; completed_pct?: number }>(res, 'Save')
  }

  async function patchGrant(body: Record<string, unknown>) {
    const res = await fetch(`/api/grants/${grantId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    await readApiJson(res, 'Save')
  }

  // Warn before closing/reloading the tab with edits that haven't reached the
  // server, and push them out when the tab is hidden or the page is left.
  useEffect(() => {
    const queued = pending.current
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (queued.size > 0 || inflight.current > 0) e.preventDefault()
    }
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        for (const key of [...queued.keys()]) void commit(key)
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('visibilitychange', onHide)
      // Leaving the workspace via in-app navigation: send what's left.
      for (const key of [...queued.keys()]) void commit(key)
    }
    // commit only touches refs and stable setters, so binding once is correct.
  }, [])

  const loadDocs = useCallback(async () => {
    const res = await fetch(`/api/documents?grant_id=${grantId}`)
    if (res.ok) {
      const data = (await res.json()) as { documents: GrantDoc[] }
      setGrantDocs(data.documents.map((d) => ({ id: d.id, name: d.name, category: d.category })))
    }
  }, [grantId])

  /** Re-read the grant record (after a server-side change to its facts). */
  const reloadGrant = useCallback(async () => {
    const g = await fetch(`/api/grants/${grantId}`)
    if (!g.ok) return
    const gd: Grant = (await g.json()).grant
    setGrant(gd)
    setDetails({
      url: gd.url ?? '',
      deadline_loi: gd.deadline_loi?.slice(0, 10) ?? '',
      deadline_full: gd.deadline_full?.slice(0, 10) ?? '',
      deadline_report: gd.deadline_report?.slice(0, 10) ?? '',
    })
    setFundingSummary(gd.requirements_raw ?? '')
  }, [grantId])

  useEffect(() => {
    ;(async () => {
      try {
        const [g, f, o, p] = await Promise.all([
          fetch(`/api/grants/${grantId}`),
          fetch(`/api/grants/${grantId}/form`),
          fetch('/api/org'),
          fetch('/api/purposes'),
        ])
        if (o.ok) {
          const od = await o.json()
          setLogoUrl(od.org?.logo_url ?? '')
        }
        if (p.ok) setPurposes((await p.json()).purposes ?? [])
        if (!g.ok) throw new Error('Grant not found.')
        const gd: Grant = (await g.json()).grant
        setGrant(gd)
        setDetails({
          url: gd.url ?? '',
          deadline_loi: gd.deadline_loi?.slice(0, 10) ?? '',
          deadline_full: gd.deadline_full?.slice(0, 10) ?? '',
          deadline_report: gd.deadline_report?.slice(0, 10) ?? '',
        })
        setFundingSummary(gd.requirements_raw ?? '')
        if (f.ok) {
          const data = await f.json()
          setForm(data.form)
          setNarrative(data.form?.narrative_draft ?? '')
          setLoi(data.form?.loi_draft ?? '')
        }
        await loadDocs()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load.')
      } finally {
        setLoading(false)
      }
    })()
  }, [grantId, loadDocs])

  // Required fields still missing an answer — drives the pre-export compliance check.
  const missingRequired = form
    ? form.fields.filter((f) => f.required && !f.answer.trim())
    : []

  /** Edit one answer locally and stage its save (committed on blur/select). */
  function setAnswer(id: string, answer: string) {
    setForm((f) =>
      f ? { ...f, fields: f.fields.map((x) => (x.id === id ? { ...x, answer } : x)) } : f
    )
    stage(`field:${id}`, async () => {
      const d = await patchForm({ answers: [{ id, answer }] })
      // Reflect the server's view without reloading the form — a reload would
      // overwrite whatever is being typed in another field right now.
      setForm((f) =>
        f
          ? {
              ...f,
              completed_pct: d.completed_pct ?? f.completed_pct,
              fields: f.fields.map((x) => (x.id === id ? { ...x, source: 'team' } : x)),
            }
          : f
      )
    })
  }

  /** For controls whose change IS the commit (dropdowns). */
  function setAnswerNow(id: string, answer: string) {
    setAnswer(id, answer)
    void commit(`field:${id}`)
  }

  function editNarrative(value: string) {
    setNarrative(value)
    stage('narrative', async () => {
      await patchForm({ narrative_draft: value })
    })
  }

  function editLoi(value: string) {
    setLoi(value)
    stage('loi', async () => {
      await patchForm({ loi_draft: value })
    })
  }

  function editSummary(value: string) {
    setFundingSummary(value)
    stage('summary', () => patchGrant({ requirements_raw: value }))
  }

  /** Submission details are saved together; dates commit on pick, the URL on blur. */
  function editDetails(next: typeof details, commitNow: boolean) {
    setDetails(next)
    stage('details', () =>
      patchGrant({
        url: next.url.trim(),
        deadline_loi: next.deadline_loi || null,
        deadline_full: next.deadline_full || null,
        deadline_report: next.deadline_report || null,
      })
    )
    if (commitNow) void commit('details')
  }

  /**
   * Build (or rebuild) the application form. The server reads the grant's
   * guidelines document when one is on file, otherwise the requirements text.
   * Regenerating replaces fields AND answers, so ask when there is work to lose.
   */
  async function generate() {
    const answered = form?.fields.filter((f) => f.answer.trim()).length ?? 0
    if (
      answered > 0 &&
      !confirm(`Regenerating replaces the current fields and ${answered} answered field(s). Continue?`)
    ) {
      return
    }
    setGenerating(true)
    setError(null)
    setGuidelinesNote(null)
    try {
      const res = await fetch('/api/ai/generate-form', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grantId }),
      })
      const data = await readApiJson<{
        form: Form
        source?: 'guidelines' | 'requirements'
        requirements_updated?: boolean
      }>(res, 'Generation')
      setForm(data.form)
      // The guidelines digest replaced "what they fund" — show the new text.
      if (data.requirements_updated) {
        pending.current.delete('summary')
        await reloadGrant()
      }
      bumpActivity()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed.')
    } finally {
      setGenerating(false)
    }
  }

  /** Upload the funder's guidelines (PDF or text) and attach it to this grant. */
  async function onGuidelinesFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingGuidelines(true)
    setGuidelinesNote(null)
    setError(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('category', 'guidelines')
      fd.append('grant_id', grantId)
      const res = await fetch('/api/documents', { method: 'POST', body: fd })
      await readApiJson(res, 'Upload')
      await loadDocs()
      bumpActivity()
      setGuidelinesNote(
        form
          ? `"${file.name}" is on file. Click Regenerate form to rebuild the fields from it.`
          : `"${file.name}" is on file. Click Generate form to build the fields from it.`
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.')
    } finally {
      setUploadingGuidelines(false)
      if (guidelinesInput.current) guidelinesInput.current.value = ''
    }
  }

  async function matchKb() {
    setMatching(true)
    setError(null)
    try {
      // Matching reads the saved form and skips answers the team wrote, so
      // those must be on the server first or they would be filled over.
      if (!(await saveFirst())) return
      const res = await fetch('/api/ai/match-kb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grantId }),
      })
      const data = await readApiJson<{ form: Form }>(res, 'Matching')
      setForm(data.form)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Matching failed.')
    } finally {
      setMatching(false)
    }
  }

  async function draft(continueFrom?: string) {
    setDrafting(true)
    setError(null)
    setNarrativeIncomplete(false)
    try {
      // The narrative is written from the SAVED answers.
      if (!(await saveFirst())) return
      // The server saves the finished draft itself; drop any staged manual
      // narrative edit so it can't overwrite the new draft afterwards.
      pending.current.delete('narrative')
      if (!continueFrom) setNarrative('')
      const res = await fetch('/api/ai/draft-narrative', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          continueFrom ? { grant_id: grantId, continue_from: continueFrom } : { grant_id: grantId }
        ),
      })
      if (!res.ok || !res.body) {
        throw new Error((await res.text()) || 'Draft failed.')
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let acc = continueFrom ? `${continueFrom} ` : ''
      let complete = false
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        acc += decoder.decode(value, { stream: true })
        if (acc.includes(STREAM_DONE)) {
          complete = true
          acc = acc.replace(STREAM_DONE, '')
        }
        setNarrative(acc)
      }
      // Ended without the completion marker → the stream was cut off.
      if (!complete) {
        setNarrativeIncomplete(true)
        setError(
          'The narrative was cut off before finishing (the request likely timed out). Finish it or restart below.'
        )
      }
    } catch (err) {
      setNarrativeIncomplete(true)
      setError(err instanceof Error ? err.message : 'Draft failed.')
    } finally {
      setDrafting(false)
      bumpActivity()
    }
  }

  // Open a print window with the org logo + grant header and the given body.
  // Shared by the full-application export and the single-doc (narrative / LOI) prints.
  // SECURITY: this window shares our origin, so everything interpolated here
  // must be escaped, and the logo must pass the strict whole-value check.
  function printDoc(docTitle: string, bodyHtml: string) {
    if (!grant) return
    const logoHtml =
      logoUrl && isSafeImageDataUri(logoUrl)
        ? `<img class="logo" src="${logoUrl}" alt=""/>`
        : ''
    const subtitle = docTitle ? `<p class="muted">${escHtml(docTitle)}</p>` : ''
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(
      grant.name
    )}${docTitle ? ` — ${escHtml(docTitle)}` : ''}</title><style>
      body{font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;max-width:720px;margin:32px auto;padding:0 16px;color:#111}
      h1{font-size:20px} h2{font-size:15px;margin-top:24px;border-bottom:1px solid #ddd;padding-bottom:4px}
      .field{margin:10px 0} .q{font-weight:600} .a{white-space:pre-wrap} .narr{white-space:pre-wrap}
      .muted{color:#666} .logo{max-height:56px;max-width:220px;margin-bottom:16px}
    </style></head><body>
      ${logoHtml}
      <h1>${escHtml(grant.name)}</h1>
      <p class="muted">${escHtml(grant.funder)} · ${escHtml(grant.funder_type)}</p>
      ${subtitle}
      ${bodyHtml}
    </body></html>`
    const w = window.open('', '_blank')
    if (!w) return
    w.document.write(html)
    w.document.close()
    w.focus()
    w.print()
  }

  // Print just the narrative — for review or mailing on its own.
  function printNarrative() {
    if (!narrative.trim()) return
    printDoc('Narrative', `<div class="narr">${escHtml(narrative).replace(/\n/g, '<br/>')}</div>`)
  }

  // Print just the letter of intent.
  function printLoi() {
    if (!loi.trim()) return
    printDoc(
      'Letter of Intent',
      `<div class="narr">${escHtml(loi).replace(/\n/g, '<br/>')}</div>`
    )
  }

  /**
   * Ask the AI to re-read this grant's own page and pull current details in.
   * Reloads afterwards so the refreshed deadline/requirements are visible
   * immediately rather than needing a manual refresh.
   */
  async function refreshFromSource() {
    setRefreshing(true)
    setRefreshNote(null)
    try {
      // Refresh reads the saved URL — make sure a just-typed one is stored.
      if (!(await saveFirst())) return
      const res = await fetch('/api/ai/grant-refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grantId }),
      })
      const text = await res.text()
      let d: {
        error?: string
        updated?: boolean
        changed?: string[]
        next_cycle?: string | null
        reason?: string
        summary?: string
      } | null = null
      try {
        d = text ? JSON.parse(text) : null
      } catch {
        d = null
      }
      if (!res.ok || !d) {
        throw new Error(d?.error || `Could not refresh (HTTP ${res.status}).`)
      }
      if (d.updated) {
        setRefreshNote(
          `Updated: ${(d.changed ?? []).join(', ')}.${d.next_cycle ? ` Next cycle: ${d.next_cycle}.` : ''}`
        )
        // Re-read the grant so the refreshed deadline and requirements show
        // immediately.
        await reloadGrant()
      } else {
        setRefreshNote(
          d.reason ||
            `Nothing changed — the page still matches what's on file.${d.next_cycle ? ` Next cycle: ${d.next_cycle}.` : ''}`
        )
      }
    } catch (err) {
      setRefreshNote(err instanceof Error ? err.message : 'Could not refresh this grant.')
    } finally {
      setRefreshing(false)
    }
  }

  function exportPdf() {
    if (!form || !grant) return
    if (
      missingRequired.length > 0 &&
      !confirm(
        `${missingRequired.length} required field(s) are still empty. Export the application anyway?`
      )
    ) {
      return
    }
    const esc = escHtml
    const sections = form.sections
      .map((section) => {
        const rows = form.fields
          .filter((f) => f.section === section)
          .map(
            (f) =>
              `<div class="field"><div class="q">${esc(f.question)}</div><div class="a">${
                esc(f.answer) || '<em>—</em>'
              }</div></div>`
          )
          .join('')
        return `<h2>${esc(section)}</h2>${rows}`
      })
      .join('')
    const loiHtml = loi
      ? `<h2>Letter of Intent</h2><div class="narr">${esc(loi).replace(/\n/g, '<br/>')}</div>`
      : ''
    const narr = narrative
      ? `<h2>Narrative</h2><div class="narr">${esc(narrative).replace(/\n/g, '<br/>')}</div>`
      : ''
    const docsHtml = grantDocs.length
      ? `<h2>Supporting documents</h2><p class="muted">Attached separately:</p><ul>${grantDocs
          .map((d) => `<li>${esc(d.name)}</li>`)
          .join('')}</ul>`
      : ''
    printDoc('', `${loiHtml}${sections}${narr}${docsHtml}`)
  }

  async function emailGrant() {
    if (
      missingRequired.length > 0 &&
      !confirm(
        `${missingRequired.length} required field(s) are still empty. Send the application anyway?`
      )
    ) {
      return
    }
    const to = prompt('Email the complete grant to (leave blank to send to yourself):')
    if (to === null) return // cancelled
    setError(null)
    try {
      // The email is built from what's saved on the server.
      if (!(await saveFirst())) return
      const res = await fetch(`/api/grants/${grantId}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(to.trim() ? { to: to.trim() } : {}),
      })
      const data = await readApiJson<{ sent_to: string }>(res, 'Email')
      alert(`Sent to ${data.sent_to}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Email failed.')
    }
  }

  async function summarizeFunding() {
    setSummarizing(true)
    setError(null)
    // The server replaces the summary; a staged manual edit must not undo it.
    pending.current.delete('summary')
    // Hard client timeout so the spinner can never hang forever.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 90_000)
    try {
      const res = await fetch('/api/ai/funding-summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grantId }),
        signal: controller.signal,
      })
      const data = await readApiJson<{ summary: string }>(res, 'Summarize')
      setFundingSummary(data.summary)
    } catch (err) {
      setError(
        controller.signal.aborted
          ? 'Summarize timed out. Please try again.'
          : err instanceof Error
            ? err.message
            : 'Could not summarize funding.'
      )
    } finally {
      clearTimeout(timer)
      setSummarizing(false)
    }
  }

  async function polishField(fieldId: string) {
    setPolishingId(fieldId)
    setError(null)
    try {
      // Persist the current text first so we polish what's on screen.
      if (!(await saveFirst())) return
      const res = await fetch('/api/ai/polish-field', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grantId, field_id: fieldId }),
      })
      const data = await readApiJson<{ form: Form }>(res, 'Polish')
      if (data.form) setForm(data.form)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Polish failed.')
    } finally {
      setPolishingId(null)
    }
  }

  async function promoteKb() {
    setPromoting(true)
    setError(null)
    try {
      // Persist any unsaved edits first so we learn the latest answers.
      if (!(await saveFirst())) return
      const res = await fetch(`/api/grants/${grantId}/promote-kb`, { method: 'POST' })
      const data = await readApiJson<{ added: number; updated: number }>(res, 'Save to KB')
      alert(`Knowledge base updated — ${data.added} new, ${data.updated} refreshed.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the knowledge base.')
    } finally {
      setPromoting(false)
    }
  }

  async function generateLoi() {
    setGeneratingLoi(true)
    setError(null)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 90_000)
    try {
      // The letter is drafted from the SAVED answers; the server saves the result.
      if (!(await saveFirst())) return
      pending.current.delete('loi')
      const res = await fetch('/api/ai/draft-loi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_id: grantId }),
        signal: controller.signal,
      })
      const data = await readApiJson<{ loi: string }>(res, 'Letter of intent')
      setLoi(data.loi)
    } catch (err) {
      setError(
        controller.signal.aborted
          ? 'Letter of intent timed out. Please try again.'
          : err instanceof Error
            ? err.message
            : 'Could not draft the letter of intent.'
      )
    } finally {
      clearTimeout(timer)
      setGeneratingLoi(false)
    }
  }

  if (loading) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (error && !grant) return <p className="text-sm text-destructive">{error}</p>

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Link
          href="/grants"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Grants
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{grant?.name}</h1>
        <p className="text-sm text-muted-foreground">
          {grant?.funder} · <span className="capitalize">{grant?.funder_type}</span>
        </p>
        {/* PROJECT (purpose). The knowledge base is organized by project, and
            every AI fill — match, narrative, LOI, polish — reads it through
            this field. Changing it is saved immediately. */}
        {grant && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="grant-purpose" className="text-xs font-medium text-muted-foreground">
              Project
            </label>
            <Select
              id="grant-purpose"
              value={grant.purpose_id}
              onChange={(e) => void moveToPurpose(e.target.value)}
              disabled={movingPurpose || purposes.length === 0}
              className="max-w-xs"
            >
              {!purposeName && <option value={grant.purpose_id}>Unknown project</option>}
              {purposes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            {movingPurpose && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            <span className="text-xs text-muted-foreground">
              AI fills use this project&apos;s knowledge base first.
            </span>
          </div>
        )}
        {/* What discovery learned, so it is never lost between the leads list
            and the workspace: tier, deadline type, next cycle, fit. */}
        {grant &&
          (grant.discovery_status ||
            grant.next_cycle ||
            grant.fit_score != null ||
            (grant.deadline_kind && grant.deadline_kind !== 'unknown' && grant.deadline_kind !== 'fixed')) && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {grant.discovery_status === 'open' && <Badge color="emerald">Open now</Badge>}
                {grant.discovery_status === 'recurring' && <Badge color="amber">Annual — between cycles</Badge>}
                {grant.discovery_status === 'unconfirmed' && <Badge color="zinc">Needs checking</Badge>}
                {grant.deadline_kind === 'rolling' && <Badge color="sky">Rolling deadline</Badge>}
                {grant.deadline_kind === 'annual' && !grant.discovery_status && <Badge color="amber">Annual program</Badge>}
                {grant.fit_score != null && <Badge color="blue">Fit {grant.fit_score}/100</Badge>}
                {grant.next_cycle && (
                  <span className="text-xs text-muted-foreground">Next cycle: {grant.next_cycle}</span>
                )}
              </div>
              {grant.fit_reasons && grant.fit_reasons.length > 0 && (
                <p className="text-xs text-muted-foreground">{grant.fit_reasons.join(' · ')}</p>
              )}
            </div>
          )}
      </div>

      {/* Submission & deadlines — when it's due and where to submit */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Submission &amp; deadlines</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            {(
              [
                ['deadline_loi', 'Letter of intent'],
                ['deadline_full', 'Full application'],
                ['deadline_report', 'Report'],
              ] as const
            ).map(([key, label]) => {
              const info = dueLabel(details[key])
              return (
                <div key={key} className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">{label}</label>
                  <Input
                    type="date"
                    value={details[key]}
                    // Picking a date is a finished edit — save right away.
                    onChange={(e) => editDetails({ ...details, [key]: e.target.value }, true)}
                  />
                  {info && (
                    <p
                      className={`text-xs ${
                        info.tone === 'over'
                          ? 'text-destructive'
                          : info.tone === 'soon'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-muted-foreground'
                      }`}
                    >
                      {info.text}
                    </p>
                  )}
                </div>
              )
            })}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Where to submit</label>
            <div className="flex gap-2">
              <Input
                value={details.url}
                onChange={(e) => editDetails({ ...details, url: e.target.value }, false)}
                onBlur={() => void commit('details')}
                placeholder="https://… application / submission page"
              />
              {details.url && (
                <Button
                  variant="outline"
                  render={
                    <a href={details.url} target="_blank" rel="noopener noreferrer" />
                  }
                >
                  <ExternalLink className="h-4 w-4" />
                  Open
                </Button>
              )}
            </div>
          </div>

        </CardContent>
      </Card>

      {/* FUNDER GUIDELINES — the ONE place every grant's source material is
          managed, whatever the grant came from (AI discovery, Grants.gov, or
          typed in). Three ways to fill it, same result: the text below feeds
          the form builder, narrative, LOI and polish; an uploaded guidelines
          document is read directly by the form builder and the summary. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Funder guidelines &amp; what they fund</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2 rounded-md border border-dashed p-3">
            <p className="text-xs font-medium text-muted-foreground">Sources</p>
            <div className="flex flex-wrap items-center gap-2">
              {/* 1. Read the funder's page. Most foundation grants are annual,
                  so a tracked grant can sit here for months with last year's
                  dates; this updates funder-published facts only — never your
                  status, notes or drafts. */}
              <Button
                variant="outline"
                size="sm"
                onClick={refreshFromSource}
                disabled={refreshing || !details.url}
                title={!details.url ? 'Add the grant URL first' : undefined}
              >
                {refreshing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Read funder page
              </Button>
              {/* 2. Summarize what's on file (reads the guidelines document
                  if there is one, Grants.gov detail for federal grants). */}
              <Button variant="outline" size="sm" onClick={summarizeFunding} disabled={summarizing}>
                {summarizing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {grant?.grantsgov_id ? 'Summarize from Grants.gov' : 'Summarize with AI'}
              </Button>
              {/* 3. Upload the funder's own spec. */}
              <input
                ref={guidelinesInput}
                type="file"
                hidden
                accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                onChange={onGuidelinesFile}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => guidelinesInput.current?.click()}
                disabled={uploadingGuidelines}
              >
                {uploadingGuidelines ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {guidelinesDoc ? 'Replace guidelines' : 'Upload guidelines (PDF)'}
              </Button>
            </div>
            {guidelinesDoc ? (
              <p className="text-xs text-muted-foreground">
                Guidelines on file:{' '}
                <a
                  href={`/api/documents/${guidelinesDoc.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium hover:underline"
                >
                  {guidelinesDoc.name}
                </a>
                . The form builder reads this document directly, so the fields are the funder&apos;s
                own questions.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                No guidelines document yet. Upload the funder&apos;s NOFO, RFP or application spec as a
                PDF and the form will be built from it instead of inferred.
              </p>
            )}
            {refreshNote && <p className="text-xs text-muted-foreground">{refreshNote}</p>}
            {guidelinesNote && <p className="text-xs text-muted-foreground">{guidelinesNote}</p>}
          </div>

          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              What they fund: the funder&apos;s priorities and eligibility. The AI uses this when
              generating the form and drafting the narrative, so your wording aligns with their intent.
            </p>
            <Textarea
              rows={6}
              value={fundingSummary}
              onChange={(e) => editSummary(e.target.value)}
              onBlur={() => void commit('summary')}
              readOnly={summarizing}
              placeholder="What this funder funds, who's eligible, what they favor… or use a source above."
            />
            {grant?.eligibility && (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium">Eligibility (from the funder):</span> {grant.eligibility}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={generate} disabled={generating}>
          {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {form ? 'Regenerate form' : 'Generate form'}
          {guidelinesDoc ? ' from guidelines' : ''}
        </Button>
        <Button
          variant="outline"
          onClick={matchKb}
          disabled={!form || matching}
          title={
            purposeName
              ? `Uses "${purposeName}" entries first, then organization-wide facts.`
              : 'Uses this grant’s project entries first, then organization-wide facts.'
          }
        >
          {matching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
          Match knowledge base
          {purposeName ? ` (${purposeName})` : ''}
        </Button>
        <Button variant="outline" onClick={() => draft()} disabled={!form || drafting}>
          {drafting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
          Draft narrative
        </Button>
        <Button variant="ghost" onClick={exportPdf} disabled={!form}>
          <Printer className="h-4 w-4" />
          Export PDF
        </Button>
        <Button variant="ghost" onClick={emailGrant} disabled={!form}>
          <Mail className="h-4 w-4" />
          Email grant
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {!form ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No application form yet. Click <span className="font-medium">Generate form</span> to
            have AI build the field list from{' '}
            {guidelinesDoc ? 'the uploaded guidelines' : 'this grant’s requirements'}.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">Completion</span>
              <span className="text-muted-foreground">{form.completed_pct}%</span>
            </div>
            <Progress value={form.completed_pct} />
            {form.generated_from === 'guidelines' && form.source_document_name && (
              <p className="text-xs text-muted-foreground">
                Fields built from the funder&apos;s guidelines: {form.source_document_name}
              </p>
            )}
          </div>

          {/* Pre-export compliance check */}
          {missingRequired.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              All required fields are complete — ready to export.
            </div>
          ) : (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-400/10 px-3 py-2 text-sm">
              <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {missingRequired.length} required field
                {missingRequired.length === 1 ? '' : 's'} still need an answer before export
              </div>
              <ul className="ml-6 list-disc space-y-0.5 text-muted-foreground">
                {missingRequired.map((f) => (
                  <li key={f.id}>
                    <a href={`#${f.id}`} className="hover:text-foreground hover:underline">
                      {f.section} · {f.question}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {form.sections.map((section) => (
            <div key={section} className="space-y-4">
              <h2 className="text-lg font-semibold tracking-tight">{section}</h2>
              {form.fields
                .filter((f) => f.section === section)
                .map((f) => (
                  <div key={f.id} id={f.id} className="scroll-mt-20 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-sm font-medium">
                        {f.question}
                        {f.required && <span className="text-destructive"> *</span>}
                      </label>
                      {SOURCE_LABEL[f.source] && (
                        <Badge color={sourceColor(f.source)}>{SOURCE_LABEL[f.source]}</Badge>
                      )}
                      {(f.type === 'textarea' || f.type === 'text') && f.answer.trim() && (
                        <button
                          type="button"
                          onClick={() => polishField(f.id)}
                          disabled={polishingId === f.id}
                          className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                          title="Clean up this section with AI"
                        >
                          {polishingId === f.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Wand2 className="h-3 w-3" />
                          )}
                          Polish
                        </button>
                      )}
                    </div>
                    {f.help_text && (
                      <p className="text-xs text-muted-foreground">{f.help_text}</p>
                    )}
                    {f.type === 'select' ? (
                      <Select value={f.answer} onChange={(e) => setAnswerNow(f.id, e.target.value)}>
                        <option value="">Select…</option>
                        {f.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </Select>
                    ) : f.type === 'file' ? (
                      grantDocs.length > 0 ? (
                        <Select
                          value={f.answer}
                          onChange={(e) => setAnswerNow(f.id, e.target.value)}
                          aria-label="Attach document"
                        >
                          <option value="">Attach a document…</option>
                          {grantDocs.map((d) => (
                            <option key={d.id} value={d.name}>
                              {d.name}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Upload a file in the Documents section below, then select it here.
                        </p>
                      )
                    ) : f.type === 'text' || f.type === 'date' || f.type === 'number' ? (
                      <Input
                        type={f.type === 'text' ? 'text' : f.type}
                        value={f.answer}
                        onChange={(e) => setAnswer(f.id, e.target.value)}
                        onBlur={() => void commit(`field:${f.id}`)}
                      />
                    ) : (
                      <Textarea
                        rows={4}
                        value={f.answer}
                        onChange={(e) => setAnswer(f.id, e.target.value)}
                        onBlur={() => void commit(`field:${f.id}`)}
                      />
                    )}
                  </div>
                ))}
            </div>
          ))}

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={promoteKb} disabled={promoting} variant="outline">
              {promoting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <BookOpen className="h-4 w-4" />
              )}
              Save answers to knowledge base
            </Button>
          </div>

          {/* Narrative */}
          <div className="space-y-3 border-t pt-6">
            <h2 className="text-lg font-semibold tracking-tight">Narrative draft</h2>

            {narrativeIncomplete && (
              <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-400/10 px-3 py-2 text-sm">
                <p className="font-medium text-amber-700 dark:text-amber-400">
                  Narrative didn’t finish
                </p>
                <p className="text-muted-foreground">
                  It stopped before completing — usually a timeout on long drafts. Your partial
                  draft is kept below. Finish it from where it stopped, or restart from scratch.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => draft(narrative)} disabled={drafting}>
                    {drafting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <FileText className="h-4 w-4" />
                    )}
                    Finish narrative
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => draft()} disabled={drafting}>
                    Restart
                  </Button>
                </div>
              </div>
            )}

            <Textarea
              rows={14}
              value={narrative}
              onChange={(e) => editNarrative(e.target.value)}
              onBlur={() => void commit('narrative')}
              // Read-only while streaming: the server saves the generated draft.
              readOnly={drafting}
              placeholder="Click 'Draft narrative' to generate from your answers, or write here."
            />
            <div className="flex flex-wrap gap-2">
              <Button onClick={printNarrative} disabled={!narrative.trim()} variant="ghost">
                <Printer className="h-4 w-4" />
                Print narrative
              </Button>
            </div>
          </div>

          {/* Letter of intent */}
          <div className="space-y-3 border-t pt-6">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">Letter of intent</h2>
              <p className="text-sm text-muted-foreground">
                A short cover letter to the funder, drafted from your answers. Fill in the bracketed
                placeholders (date, contact) before sending.
              </p>
            </div>
            <Button onClick={generateLoi} disabled={generatingLoi}>
              {generatingLoi ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Mail className="h-4 w-4" />
              )}
              {loi ? 'Regenerate letter' : 'Generate letter of intent'}
            </Button>
            {loi && (
              <>
                <Textarea
                  rows={12}
                  value={loi}
                  onChange={(e) => editLoi(e.target.value)}
                  onBlur={() => void commit('loi')}
                  readOnly={generatingLoi}
                />
                <div className="flex flex-wrap gap-2">
                  <Button onClick={printLoi} disabled={!loi.trim()} variant="ghost">
                    <Printer className="h-4 w-4" />
                    Print letter
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Grant-level panels (independent of the form) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Budget</CardTitle>
        </CardHeader>
        <CardContent>
          <BudgetPanel grantId={grantId} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Documents</CardTitle>
        </CardHeader>
        <CardContent>
          <GrantDocumentsPanel
            grantId={grantId}
            onChange={() => {
              bumpActivity()
              loadDocs()
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Activity</CardTitle>
        </CardHeader>
        <CardContent>
          <ActivityPanel grantId={grantId} refreshKey={activityKey} />
        </CardContent>
      </Card>

      {/* Autosave status — always visible so a failed save is never silent. */}
      {saveState !== 'idle' && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs shadow-sm ${
            saveState === 'error'
              ? 'border-destructive/40 bg-background text-destructive'
              : 'bg-background text-muted-foreground'
          }`}
        >
          {saveState === 'saving' && <Loader2 className="h-3 w-3 animate-spin" />}
          {saveState === 'saved' && <CheckCircle2 className="h-3 w-3 text-emerald-600" />}
          {saveState === 'error' && <AlertTriangle className="h-3 w-3" />}
          {saveState === 'saving'
            ? 'Saving…'
            : saveState === 'saved'
              ? 'All changes saved'
              : saveState === 'unsaved'
                ? 'Editing…'
                : 'Save failed'}
          {saveState === 'error' && (
            <button
              type="button"
              onClick={() => void flushSaves()}
              className="font-medium underline underline-offset-2"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  )
}
