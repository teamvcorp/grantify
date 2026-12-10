'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'

const ITEMS = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/orgs', label: 'Organizations' },
  { href: '/admin/users', label: 'Users' },
  { href: '/admin/support', label: 'Support inbox' },
  { href: '/admin/system', label: 'System' },
] as const

export function AdminNav() {
  const pathname = usePathname()
  return (
    <nav className="flex flex-wrap gap-1">
      {ITEMS.map((it) => {
        const active = it.href === '/admin' ? pathname === '/admin' : pathname.startsWith(it.href)
        return (
          <Link
            key={it.href}
            href={it.href}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
              active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
            )}
          >
            {it.label}
          </Link>
        )
      })}
    </nav>
  )
}
