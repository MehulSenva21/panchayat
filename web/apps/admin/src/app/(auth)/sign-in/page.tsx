import { PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NoAdminAccess } from '@/components/session/access-states';
import { StaffSignInFlow } from '@/features/auth/staff-sign-in-flow';
import { adminReturnTo, consentPath } from '@/lib/access/admin-outcome';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'Sign in' };

/** Officials only: the API refuses every other number and never creates an account here. */
export default async function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  const { returnTo } = await searchParams;
  const target = adminReturnTo(typeof returnTo === 'string' ? returnTo : undefined);
  const context = await getStaffContext();
  if (context.state === 'ready') redirect(target);
  if (context.state === 'consent') redirect(consentPath(target));
  if (context.state === 'no-access') return <NoAdminAccess />;

  return (
    <>
      <PageHeader
        title="Sign in"
        description="For Panchayat officials and administrators. Use the mobile number registered for your role."
      />
      <StaffSignInFlow returnTo={target} />
    </>
  );
}
