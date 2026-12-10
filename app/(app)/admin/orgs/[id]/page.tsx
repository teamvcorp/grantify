import { OrgDetail } from '@/components/admin/org-detail'

export const metadata = { title: 'Organization · Admin' }

export default async function AdminOrgPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <OrgDetail id={id} />
}
