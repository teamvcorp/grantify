'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/catalyst/badge'
import { Select } from '@/components/catalyst/select'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Plus, Pencil, Trash2, Loader2 } from 'lucide-react'
import { KB_CATEGORIES } from '@/lib/schemas'

interface Entry {
  id: string
  question: string
  answer: string
  category: string
  tags: string[]
  times_used: number
  purpose_id: string | null
}

interface PurposeOption {
  id: string
  name: string
}

type FormState = {
  question: string
  answer: string
  category: string
  tags: string
  purposeId: string
}

const EMPTY: FormState = {
  question: '',
  answer: '',
  category: 'other',
  tags: '',
  purposeId: '',
}

export function KbManager() {
  const [items, setItems] = useState<Entry[] | null>(null)
  const [purposes, setPurposes] = useState<PurposeOption[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  // 'all' | 'org' (org-wide only) | a purpose id. Drives both the grouped
  // list and the default project for a new entry.
  const [filter, setFilter] = useState<string>('all')

  // id → name for showing which project an entry belongs to.
  const purposeName = (id: string | null) =>
    id ? (purposes.find((p) => p.id === id)?.name ?? 'Project') : null

  // ORGANISED BY PROJECT. Org-wide facts (EIN, history, leadership) come
  // first because every grant can use them; then one section per project.
  // This mirrors how the AI form filler reads the KB: for a grant it prefers
  // entries from the grant's own project, uses org-wide entries freely, and
  // uses other projects' entries only for organisation-level facts.
  const groups = (() => {
    if (!items) return []
    const byPurpose = new Map<string, Entry[]>()
    for (const e of items) {
      const key = e.purpose_id ?? ''
      if (!byPurpose.has(key)) byPurpose.set(key, [])
      byPurpose.get(key)!.push(e)
    }
    const out: { key: string; title: string; hint: string; entries: Entry[] }[] = []
    if (filter === 'all' || filter === 'org') {
      out.push({
        key: 'org',
        title: 'Organization-wide',
        hint: 'Facts about the organization itself. Used for every grant.',
        entries: byPurpose.get('') ?? [],
      })
    }
    for (const p of purposes) {
      if (filter !== 'all' && filter !== p.id) continue
      out.push({
        key: p.id,
        title: p.name,
        hint: 'Used first when filling grants under this project.',
        entries: byPurpose.get(p.id) ?? [],
      })
    }
    // Entries tied to a project that no longer exists: keep them visible so
    // nothing silently disappears; the user can re-file them.
    if (filter === 'all') {
      const known = new Set(['', ...purposes.map((p) => p.id)])
      const orphans = items.filter((e) => !known.has(e.purpose_id ?? ''))
      if (orphans.length > 0) {
        out.push({
          key: 'orphan',
          title: 'Deleted project',
          hint: 'The project these belonged to was removed. Edit each one to re-file it.',
          entries: orphans,
        })
      }
    }
    return out
  })()

  async function load() {
    try {
      const res = await fetch('/api/kb')
      if (!res.ok) throw new Error('Could not load entries.')
      setItems((await res.json()).entries)
      setListError(null)
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Could not load entries.')
      setItems([])
    }
  }
  useEffect(() => {
    void (async () => {
      await load()
      const res = await fetch('/api/purposes')
      if (res.ok) setPurposes((await res.json()).purposes)
    })()
  }, [])

  function openCreate(purposeId = '') {
    setEditingId(null)
    // A new entry lands in the project currently being viewed.
    setForm({ ...EMPTY, purposeId })
    setFormError(null)
    setOpen(true)
  }
  function openEdit(e: Entry) {
    setEditingId(e.id)
    setForm({
      question: e.question,
      answer: e.answer,
      category: e.category,
      tags: e.tags.join(', '),
      purposeId: e.purpose_id ?? '',
    })
    setFormError(null)
    setOpen(true)
  }

  async function save() {
    setSaving(true)
    setFormError(null)
    const payload = {
      question: form.question.trim(),
      answer: form.answer.trim(),
      category: form.category,
      tags: form.tags.split(',').map((s) => s.trim()).filter(Boolean),
      purpose_id: form.purposeId || null,
    }
    try {
      const res = await fetch(editingId ? `/api/kb/${editingId}` : '/api/kb', {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Save failed.')
      setOpen(false)
      await load()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Save failed.')
    } finally {
      setSaving(false)
    }
  }

  async function remove(e: Entry) {
    if (!confirm('Delete this entry?')) return
    const res = await fetch(`/api/kb/${e.id}`, { method: 'DELETE' })
    if (res.ok) load()
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Knowledge base</h1>
          <p className="text-sm text-muted-foreground">
            Reusable answers, organized by project. When the AI fills a grant it uses the
            grant&apos;s own project first, then organization-wide facts.
          </p>
        </div>
        <Button onClick={() => openCreate(filter === 'all' || filter === 'org' ? '' : filter)}>
          <Plus className="h-4 w-4" />
          New entry
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="kb-filter" className="text-xs font-medium text-muted-foreground">
          Show
        </label>
        <Select
          id="kb-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="max-w-xs"
        >
          <option value="all">All projects</option>
          <option value="org">Organization-wide only</option>
          {purposes.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>

      {listError && <p className="text-sm text-destructive">{listError}</p>}

      {items === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No entries yet. Add your mission, outcomes, financials, and other reusable answers.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-8">
          {groups.map((g) => (
            <section key={g.key} className="space-y-3">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold">
                    {g.title}{' '}
                    <span className="text-sm font-normal text-muted-foreground">
                      ({g.entries.length})
                    </span>
                  </h2>
                  <p className="text-xs text-muted-foreground">{g.hint}</p>
                </div>
                {g.key !== 'orphan' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openCreate(g.key === 'org' ? '' : g.key)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add here
                  </Button>
                )}
              </div>
              {g.entries.length === 0 ? (
                <p className="rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground">
                  Nothing filed under this project yet. Answers the AI learns from a submitted
                  grant land here automatically.
                </p>
              ) : (
                g.entries.map((e) => (
                  <Card key={e.id}>
                    <CardContent className="space-y-1 py-4">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium">{e.question}</p>
                        <div className="flex shrink-0 gap-1">
                          <Button variant="ghost" size="icon-sm" onClick={() => openEdit(e)}>
                            <Pencil className="h-3.5 w-3.5" />
                            <span className="sr-only">Edit</span>
                          </Button>
                          <Button variant="ghost" size="icon-sm" onClick={() => remove(e)}>
                            <Trash2 className="h-3.5 w-3.5" />
                            <span className="sr-only">Delete</span>
                          </Button>
                        </div>
                      </div>
                      <p className="text-sm text-muted-foreground">{e.answer}</p>
                      <div className="flex flex-wrap items-center gap-1 pt-1">
                        <Badge color="emerald" className="capitalize">
                          {e.category}
                        </Badge>
                        {g.key === 'orphan' && purposeName(e.purpose_id) && (
                          <Badge color="violet">{purposeName(e.purpose_id)}</Badge>
                        )}
                        {e.tags.map((t) => (
                          <Badge key={t} color="zinc">
                            {t}
                          </Badge>
                        ))}
                        {e.times_used > 0 && (
                          <span className="text-xs text-muted-foreground">
                            used {e.times_used}×
                          </span>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </section>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit entry' : 'New entry'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="kb-q">Question</Label>
              <Input
                id="kb-q"
                value={form.question}
                onChange={(e) => setForm({ ...form, question: e.target.value })}
                placeholder="What is your organization's mission?"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="kb-a">Answer</Label>
              <Textarea
                id="kb-a"
                value={form.answer}
                onChange={(e) => setForm({ ...form, answer: e.target.value })}
                rows={4}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="kb-cat">Category</Label>
                <Select
                  id="kb-cat"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="capitalize"
                >
                  {KB_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="kb-tags">Tags (comma-separated)</Label>
                <Input
                  id="kb-tags"
                  value={form.tags}
                  onChange={(e) => setForm({ ...form, tags: e.target.value })}
                  placeholder="mission, overview"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="kb-purpose">Project (purpose)</Label>
              <Select
                id="kb-purpose"
                value={form.purposeId}
                onChange={(e) => setForm({ ...form, purposeId: e.target.value })}
              >
                <option value="">Org-wide (no specific project)</option>
                {purposes.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </div>
            {formError && <p className="text-sm text-destructive">{formError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button
              onClick={save}
              disabled={saving || !form.question.trim() || !form.answer.trim()}
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {editingId ? 'Save changes' : 'Create'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
