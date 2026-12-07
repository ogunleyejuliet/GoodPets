import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getSafeReturnUrl } from '@/lib/auth-validation';
import PetsManager from './PetsManager';

export const dynamic = 'force-dynamic';

export default async function DashboardPetsPage({
  searchParams,
}: {
  searchParams?: { edit?: string | string[]; returnUrl?: string | string[] };
}) {
  const user = await requireUser();
  if (!user) {
    redirect('/auth?mode=login&returnUrl=%2Fdashboard%2Fpets');
  }

  if (user.role !== 'CUSTOMER') {
    return null;
  }

  const rawEdit = Array.isArray(searchParams?.edit)
    ? searchParams?.edit[0]
    : searchParams?.edit;
  const rawReturnUrl = Array.isArray(searchParams?.returnUrl)
    ? searchParams?.returnUrl[0]
    : searchParams?.returnUrl;

  const safeReturnUrl = rawReturnUrl ? getSafeReturnUrl(rawReturnUrl, '') : '';

  return (
    <PetsManager
      initialEditPetId={rawEdit ? rawEdit.trim() : null}
      returnUrl={safeReturnUrl || null}
    />
  );
}
