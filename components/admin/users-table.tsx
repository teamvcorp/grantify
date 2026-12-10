'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Input } from '@/components/catalyst/input'
import { Badge } from '@/components/catalyst/badge'
import { Button } from '@/components/catalyst/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { readApiJson } from '@/lib/ui'
import { fmtDate, fmtDateTime } from './admin-shared'

interface UserRow {
  id: string
  email: string
  name: string
  role: string
  platform_admin: boolean
  org_id: string
  org_name: string
  last_login: string | null
  created_at: string
  welcome_email_sent_at: string | null
}

export function UsersTable() {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<UserRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (query: string) => {
    try {
      const res = await fetch(`/api/admin/users?q=${encodeURIComponent(query)}`)
      setRows((await readApiJson<{ users: UserRow[] }>(res, 'Users')).users)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load.')
    }
  }, [])

  useEffect(() => {
    const handle = setTimeout(() => {
      void load(q)
    }, 250)
    return () => clearTimeout(handle)
  }, [q, load])

  async function togglePlatformAdmin(u: UserRow) {
    const next = !u.platform_admin
    const verb = next ? 'Grant' : 'Revoke'
    if (!confirm(`${verb} PLATFORM admin for ${u.email}?\n\nThis is operator access to every organization, not the org role.`)) return
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform_admin: next }),
      })
      await readApiJson(res, 'Platform admin')
      await load(q)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update.')
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <Input placeholder="Search by name or email…" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" />
        {rows && <p className="text-sm text-muted-foreground">{rows.length} shown</p>}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>User</TableHead>
              <TableHead>Organization</TableHead>
              <TableHead>Org role</TableHead>
              <TableHead>Platform</TableHead>
              <TableHead>Last login</TableHead>
              <TableHead>Welcome</TableHead>
              <TableHead>Joined</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows === null ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground">Loading…</TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground">No users match.</TableCell>
              </TableRow>
            ) : (
              rows.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <p className="font-medium">{u.name}</p>
                    <p className="text-xs text-muted-foreground">{u.email}</p>
                  </TableCell>
                  <TableCell>
                    <Link href={`/admin/orgs/${u.org_id}`} className="text-primary underline-offset-2 hover:underline">
                      {u.org_name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge color="zinc" className="capitalize">{u.role}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      {u.platform_admin ? <Badge color="purple">admin</Badge> : <span className="text-xs text-muted-foreground">—</span>}
                      <Button plain onClick={() => togglePlatformAdmin(u)} className="text-xs">
                        {u.platform_admin ? 'Revoke' : 'Grant'}
                      </Button>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{fmtDateTime(u.last_login)}</TableCell>
                  <TableCell className="text-muted-foreground">{u.welcome_email_sent_at ? 'sent' : 'pending'}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(u.created_at)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
