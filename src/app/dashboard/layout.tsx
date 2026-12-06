import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import DashboardShell, { StaffRestrictionView } from './DashboardShell';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Customer Dashboard',
  description: 'Manage your Good Pets profile, pets, and bookings.',
  robots: {
    index: false,
    follow: false,
  },
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();

  if (!user) {
    redirect('/auth?mode=login&returnUrl=%2Fdashboard');
  }

  if (user.role !== 'CUSTOMER') {
    return <StaffRestrictionView role={user.role} />;
  }

  return (
    <DashboardShell
      customer={{
        id: user.id,
        customerId: user.customerId,
        name: user.name,
        email: user.email,
      }}
    >
      {children}
    </DashboardShell>
  );
}
