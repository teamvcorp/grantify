'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/catalyst/button'
import { Badge } from '@/components/catalyst/badge'
import { Select } from '@/components/catalyst/select'
import { Textarea } from '@/components/catalyst/textarea'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Loader2 } from 'lucide-react'
import { readApiJson } from '@/lib/ui'
import { cn } from '@/lib/utils'
import {
  MessageList,
  fmtWhen,
  kindLabel,
  statusColor,
  type ThreadMessage,
  type ThreadSummary,
} from '@/components/support/support-shared'

interface InboxThread extends ThreadSummary {
  org_name: string
  user_email: string
  user_name: string
}

interface ThreadDetail {
  thread: ThreadSummary
  messages: ThreadMessage[]
  org: { id: string; name: string; plan: string } | null
  opener: { name: string; email: string } | null
}

export function SupportInbox() {
  const router = useRouter()
  const params = useSearchParams()
  const activeId = params.get('thread')

  const [filter, setFilter] = useState('active')
  const [threads, setThreads] = useState<InboxThread[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/support?status=${filter}`)
      setThreads((await readApiJson<{ threads: InboxThread[] }>(res, 'Inbox')).threads)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load.')
    }
  }, [filter])

  useEffect(() => {
    void (async () => {
      await load()
    })()
  }, [load])

  return (
    <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="w-40">
            <option value="active">Open + answered</option>
            <option value="open">Needs reply</option>
            <option value="answered">Answered</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </Select>
          {threads && <span className="text-xs text-muted-foreground">{threads.length}</span>}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <ul className="divide-y rounded-lg border">
          {threads === null ? (
            <li className="p-3 text-sm text-muted-foreground">Loading…</li>
          ) : threads.length === 0 ? (
            <li className="p-3 text-sm text-muted-foreground">Nothing here.</li>
          ) : (
            threads.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => router.push(`/admin/support?thread=${t.id}`)}
                  className={cn('block w-full p-3 text-left hover:bg-accent/40', t.id === activeId && 'bg-accent/60')}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className={cn('truncate text-sm', t.last_author === 'user' && t.status === 'open' ? 'font-semibold' : 'font-medium')}>
                      {t.subject}
                    </p>
                    <Badge color={statusColor(t.status)} className="shrink-0 capitalize">{t.status}</Badge>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {t.org_name} · {t.user_name || t.user_email}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {kindLabel(t.kind)} · {fmtWhen(t.last_message_at)}
                  </p>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>

      <div>
        {activeId ? (
          <ThreadPane id={activeId} onChanged={load} />
        ) : (
          <p className="text-sm text-muted-foreground">Select a thread.</p>
        )}
      </div>
    </div>
  )
}

function ThreadPane({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [data, setData] = useState<ThreadDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setData(await readApiJson<ThreadDetail>(await fetch(`/api/admin/support/${id}`), 'Thread'))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load.')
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
      const res = await fetch(`/api/admin/support/${id}`, {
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

  async function setStatus(status: string) {
    try {
      const res = await fetch(`/api/admin/support/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      await readApiJson(res, 'Status')
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update.')
    }
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>
  const { thread, org, opener } = data

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="min-w-0">
          <CardTitle className="text-base">{thread.subject}</CardTitle>
          <p className="text-xs text-muted-foreground">
            {kindLabel(thread.kind)} · {opener ? `${opener.name} <${opener.email}>` : 'unknown user'} ·{' '}
            {org ? (
              <Link href={`/admin/orgs/${org.id}`} className="text-primary underline-offset-2 hover:underline">
                {org.name}
              </Link>
            ) : (
              'unknown org'
            )}
            {org && <span className="capitalize"> ({org.plan})</span>}
          </p>
        </div>
        <Select value={thread.status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="w-32 capitalize">
          <option value="open">Open</option>
          <option value="answered">Answered</option>
          <option value="closed">Closed</option>
        </Select>
      </CardHeader>
      <CardContent className="space-y-4">
        <MessageList messages={data.messages} mine="admin" />
        <form onSubmit={send} className="space-y-2 border-t pt-4">
          <Textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={5000} placeholder="Reply as the Grant OS team… (the customer is emailed)" />
          <Button type="submit" color="emerald" disabled={busy || !reply.trim()}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Send reply
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
