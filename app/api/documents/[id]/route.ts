import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { del, get } from '@vercel/blob'
import { auth } from '@/lib/auth'
import { documents } from '@/lib/collections'

/**
 * /api/documents/[id]
 *  - GET: stream the (private) blob back to an authenticated org member.
 *  - DELETE: remove the blob + metadata.
 * The store is private, so files are never served by a public URL — only through
 * this org-scoped handler.
 */
export const runtime = 'nodejs'

/** Types that cannot execute script, so they may preview in the browser. No SVG. */
const INLINE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'])

async function scoped(id: string) {
  const session = await auth()
  if (!session?.user?.org_id) return { error: 'Not authenticated.', status: 401 as const }
  if (!ObjectId.isValid(id)) return { error: 'Invalid id.', status: 400 as const }
  return { filter: { _id: new ObjectId(id), org_id: new ObjectId(session.user.org_id) } }
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const s = await scoped(id)
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })

  const col = await documents()
  const doc = await col.findOne(s.filter)
  if (!doc) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  try {
    const result = await get(doc.pathname, { access: 'private' })
    if (!result || result.statusCode !== 200) {
      return NextResponse.json({ error: 'File unavailable.' }, { status: 404 })
    }
    // SECURITY: the stored type came from the UPLOADER's browser, so it is
    // untrusted. Serving an uploaded text/html or image/svg+xml file inline from
    // our own origin would run its script as whichever teammate opened it
    // (stored XSS). Only known-passive types preview inline; everything else is
    // forced to download, and nosniff stops the browser guessing a type.
    const type = doc.file_type || result.blob.contentType || ''
    const inline = INLINE_TYPES.has(type)
    // RFC 6266/5987: the quoted fallback is ASCII-only, filename* carries the real name.
    const asciiName = doc.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    return new Response(result.stream, {
      headers: {
        'Content-Type': inline ? type : 'application/octet-stream',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not load file.'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const s = await scoped(id)
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })

  const col = await documents()
  const doc = await col.findOne(s.filter)
  if (!doc) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  // Remove the blob first; if that fails we keep the metadata so it isn't orphaned.
  try {
    await del(doc.pathname)
  } catch {
    // Blob may already be gone; proceed to remove metadata regardless.
  }
  await col.deleteOne(s.filter)
  return NextResponse.json({ ok: true })
}
