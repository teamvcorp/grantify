'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Button } from '@/components/catalyst/button'
import { Badge } from '@/components/catalyst/badge'
import { Input } from '@/components/catalyst/input'
import { Select } from '@/components/catalyst/select'
import { Textarea } from '@/components/catalyst/textarea'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Loader2, LifeBuoy, Lightbulb, ArrowLeft } from 'lucide-react'
import { readApiJson } from '@/lib/ui'
import { SUPPORT_KINDS } from '@/lib/schemas'
import { MessageList, type ThreadSummary, type ThreadMessage, statusColor, kindLabel, fmtWhen } from './support-shared'

/**
 * Customer support center (/support). Lists this org's threads, opens new
 * ones (paid plans), and shows one thread with a reply box. The server scopes
 * everything by org; this component never sends an org id.
 */

interface ListResponse {
  threads: ThreadSummary[]
  can_open: boolean
  plan: string
  support_email: string | null
}

export function SupportCenter() {
  const router = useRouter()
  const params = useSearchParams()
  const activeId = params.get('thread')

  const [data, setData] = useState<ListResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/support')
      setData(await readApiJson<ListResponse>(res, 'Support'))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load support.')
    }
  }, [])

  useEffect(() => {
    void (async () => {
      await load()
    })()
  }, [load])

  function open(id: string | null) {
    router.push(id ? `/support?thread=${id}` : '/support')
  }

  if (activeId) {
    return <ThreadView id={activeId} onBack={() => open(null)} onChanged={load} />
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Support</h1>
          <p className="text-sm text-muted-foreground">
            Ask for help or send a recommendation. We read every message.
          </p>
        </div>
        {data?.can_open && !composing && (
          <Button color="emerald" onClick={() => setComposing(true)}>
            New request
          </Button>
        )}
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {data && !data.can_open && (
        <Card>
          <CardContent className="space-y-2 pt-6 text-sm">
            <p>
              In-app messaging is included with the Basic and Pro plans. You are on the{' '}
              <span className="font-medium capitalize">{data.plan}</span> plan.
            </p>
            {data.support_email ? (
              <p>
                You can still reach us by email at{' '}
                <a className="text-primary underline-offset-2 hover:underline" href={`mailto:${data.support_email}`}>
                  {data.support_email}
                </a>
                .
              </p>
            ) : null}
            <p className="text-muted-foreground">Upgrade from Settings → Plan &amp; billing to message us here.</p>
          </CardContent>
        </Card>
      )}

      {composing && (
        <NewRequestForm
          onCancel={() => setComposing(false)}
          onCreated={(id) => {
            setComposing(false)
            void load()
            open(id)
          }}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your requests</CardTitle>
        </CardHeader>
        <CardContent>
          {data === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : data.threads.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <ul className="divide-y">
              {data.threads.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => open(t.id)}
                    className="flex w-full items-center justify-between gap-4 py-3 text-left hover:bg-accent/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {t.kind === 'help' ? (
                        <LifeBuoy className="h-4 w-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <Lightbulb className="h-4 w-4 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-medium">{t.subject}</p>
                        <p className="text-xs text-muted-foreground">
                          {kindLabel(t.kind)} · {t.message_count} message{t.message_count === 1 ? '' : 's'} ·{' '}
                          {fmtWhen(t.last_message_at)}
                        </p>
                      </div>
                    </div>
                    <Badge color={statusColor(t.status)} className="shrink-0 capitalize">
                      {t.status}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function NewRequestForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (id: string) => void }) {
  const [kind, setKind] = useState<(typeof SUPPORT_KINDS)[number]>('help')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    try {
      const res = await fetch('/api/support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, subject, body }),
      })
      const data = await readApiJson<{ thread: ThreadSummary }>(res, 'Send request')
      onCreated(data.thread.id)
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Could not send.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">New request</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
            <div className="space-y-1.5">
              <Label htmlFor="kind">Type</Label>
              <Select id="kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="help">Help</option>
                <option value="recommendation">Recommendation</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="subject">Subject</Label>
              <Input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={160} required />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="body">Message</Label>
            <Textarea id="body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} required />
            <p className="text-xs text-muted-foreground">
              {kind === 'help'
                ? 'What were you trying to do, and what happened instead?'
                : 'What would make Grant OS more useful for your team?'}
            </p>
          </div>
          {err && <p className="text-sm text-destructive">{err}</p>}
          <div className="flex gap-2">
            <Button type="submit" color="emerald" disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Send
            </Button>
            <Button type="button" plain onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function ThreadView({ id, onBack, onChanged }: { id: string; onBack: () => void; onChanged: () => void }) {
  const [thread, setThread] = useState<ThreadSummary | null>(null)
  const [messages, setMessages] = useState<ThreadMessage[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/support/${id}`)
      const data = await readApiJson<{ thread: ThreadSummary; messages: ThreadMessage[] }>(res, 'Thread')
      setThread(data.thread)
      setMessages(data.messages)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this request.')
    }
  }, [id])

  useEffect(() => {
    void (async () => {
      await load()
    })()
  }, [load])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!reply.trim()) return
    setBusy(true)
    try {
      const res = await fetch(`/api/support/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: reply }),
      })
      await readApiJson(res, 'Reply')
      setReply('')
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> All requests
      </button>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {thread && (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle className="text-base">{thread.subject}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {kindLabel(thread.kind)} · opened {fmtWhen(thread.created_at)}
              </p>
            </div>
            <Badge color={statusColor(thread.status)} className="capitalize">
              {thread.status}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            <MessageList messages={messages} mine="user" />
            <form onSubmit={send} className="space-y-2 border-t pt-4">
              <Label htmlFor="reply">Reply</Label>
              <Textarea id="reply" rows={4} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={5000} />
              <div className="flex items-center gap-3">
                <Button type="submit" color="emerald" disabled={busy || !reply.trim()}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Send reply
                </Button>
                {thread.status === 'closed' && (
                  <span className="text-xs text-muted-foreground">Replying will reopen this request.</span>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
