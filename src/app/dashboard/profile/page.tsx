import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getSafeReturnUrl } from '@/lib/auth-validation';
import ProfileForm from './ProfileForm';

export const dynamic = 'force-dynamic';

export default async function DashboardProfilePage({
  searchParams,
}: {
  searchParams?: { returnUrl?: string | string[] };
}) {
  const user = await requireUser();
  if (!user) {
    redirect('/auth?mode=login&returnUrl=%2Fdashboard%2Fprofile');
  }

  if (user.role !== 'CUSTOMER') {
    return null;
  }

  const rawReturnUrl = Array.isArray(searchParams?.returnUrl)
    ? searchParams?.returnUrl[0]
    : searchParams?.returnUrl;
  const safeReturnUrl = rawReturnUrl ? getSafeReturnUrl(rawReturnUrl, '') : '';

  return <ProfileForm returnUrl={safeReturnUrl || null} />;
}
