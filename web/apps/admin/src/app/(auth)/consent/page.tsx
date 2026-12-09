import { PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NoAdminAccess, ServiceUnavailable } from '@/components/session/access-states';
import { ConsentForm } from '@/features/auth/consent-form';
import { adminReturnTo, consentPath, signInPath } from '@/lib/access/admin-outcome';
import { getStaffContext } from '@/lib/session/staff';

export const metadata: Metadata = { title: 'Accept the updated terms' };

/**
 * An official who owes consent to the current terms accepts them here, as themselves (the API
 * records it under their own account). Until then the API refuses every /admin request.
 */
export default async function ConsentPage({ searchParams }: PageProps<'/consent'>) {
  const { returnTo } = await searchParams;
  const target = adminReturnTo(typeof returnTo === 'string' ? returnTo : undefined);
  const context = await getStaffContext();
  if (context.state === 'signed-out') redirect(signInPath(target));
  if (context.state === 'ready') redirect(target);
  if (context.state === 'no-access') return <NoAdminAccess />;
  if (context.state === 'unavailable') return <ServiceUnavailable retryHref={consentPath(target)} />;

  return (
    <>
      <PageHeader
        title="Accept the updated terms"
        description="The terms have changed since you last signed in. Please read and accept them to continue."
      />
      <ConsentForm required={context.required} returnTo={target} />
    </>
  );
}
