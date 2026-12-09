import { PageHeader } from '@gp/ui';
import { safeReturnTo } from '@gp/validation';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SignInFlow } from '@/features/auth/sign-in-flow';
import { getAccessToken } from '@/lib/session/server';

export const metadata: Metadata = { title: 'Sign in', robots: { index: false } };

/**
 * Citizen sign-in (a new number is still registered here once the terms are accepted, as before; the
 * page also links to /sign-up). Someone already signed in goes straight on.
 */
export default async function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  const { returnTo } = await searchParams;
  const target = safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined);
  if (await getAccessToken()) redirect(target);

  return (
    <>
      <PageHeader
        title="Sign in"
        description="Use your mobile number. If you are new, your account is created when you accept the terms."
      />
      <SignInFlow returnTo={target} />
    </>
  );
}
