'use client'

import { cn } from '@/lib/utils'

/** Shapes and small helpers shared by the customer support center and the admin inbox. */

export interface ThreadSummary {
  id: string
  org_id: string
  user_id: string
  kind: 'help' | 'recommendation'
  subject: string
  status: 'open' | 'answered' | 'closed'
  message_count: number
  created_at: string
  updated_at: string
  last_message_at: string
  last_author: 'user' | 'admin'
}

export interface ThreadMessage {
  id: string
  author: 'user' | 'admin'
  author_name: string
  body: string
  created_at: string
}

export function statusColor(status: ThreadSummary['status']): 'amber' | 'emerald' | 'zinc' {
  return status === 'open' ? 'amber' : status === 'answered' ? 'emerald' : 'zinc'
}

export function kindLabel(kind: ThreadSummary['kind']): string {
  return kind === 'help' ? 'Help' : 'Recommendation'
}

export function fmtWhen(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * Message bubbles. `mine` says which side the viewer is on so their own
 * messages sit on the right. Bodies render as text (React escapes), with
 * whitespace preserved — no HTML is ever interpreted.
 */
export function MessageList({ messages, mine }: { messages: ThreadMessage[]; mine: 'user' | 'admin' }) {
  if (messages.length === 0) return <p className="text-sm text-muted-foreground">No messages.</p>
  return (
    <ol className="space-y-3">
      {messages.map((m) => {
        const own = m.author === mine
        return (
          <li key={m.id} className={cn('flex', own ? 'justify-end' : 'justify-start')}>
            <div
              className={cn(
                'max-w-[85%] rounded-lg px-3 py-2 text-sm',
                own ? 'bg-primary text-primary-foreground' : 'bg-muted'
              )}
            >
              <p className={cn('mb-1 text-xs', own ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
                {m.author_name} · {fmtWhen(m.created_at)}
              </p>
              <p className="whitespace-pre-wrap break-words">{m.body}</p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
