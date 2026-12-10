'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Input } from '@/components/catalyst/input'
import { Badge } from '@/components/catalyst/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { readApiJson } from '@/lib/ui'
import { fmtCents, fmtDate, planColor } from './admin-shared'

interface OrgRow {
  id: string
  name: string
  ein: string
  plan: string
  ai_credits_cents: number | null
  ai_spent_cents: number
  member_count: number
  grant_count: number
  stripe_customer_id: string | null
  created_at: string
}

export function OrgsTable() {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<OrgRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const handle = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(`/api/admin/orgs?q=${encodeURIComponent(q)}`)
          setRows((await readApiJson<{ orgs: OrgRow[] }>(res, 'Organizations')).orgs)
          setError(null)
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not load.')
        }
      })()
    }, 250)
    return () => clearTimeout(handle)
  }, [q])

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <Input placeholder="Search organizations…" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" />
        {rows && <p className="text-sm text-muted-foreground">{rows.length} shown</p>}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Organization</TableHead>
              <TableHead>Plan</TableHead>
              <TableHead className="text-right">Members</TableHead>
              <TableHead className="text-right">Grants</TableHead>
              <TableHead className="text-right">Credits</TableHead>
              <TableHead className="text-right">AI spent</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows === null ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground">Loading…</TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground">No organizations match.</TableCell>
              </TableRow>
            ) : (
              rows.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>
                    <Link href={`/admin/orgs/${o.id}`} className="font-medium text-primary underline-offset-2 hover:underline">
                      {o.name}
                    </Link>
                    {o.ein && <span className="ml-2 text-xs text-muted-foreground">EIN {o.ein}</span>}
                  </TableCell>
                  <TableCell>
                    <Badge color={planColor(o.plan)} className="capitalize">{o.plan}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{o.member_count}</TableCell>
                  <TableCell className="text-right tabular-nums">{o.grant_count}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtCents(o.ai_credits_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtCents(o.ai_spent_cents)}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(o.created_at)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
