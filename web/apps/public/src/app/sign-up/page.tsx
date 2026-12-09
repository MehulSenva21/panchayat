import { PageHeader } from '@gp/ui';
import { safeReturnTo } from '@gp/validation';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SignInFlow } from '@/features/auth/sign-in-flow';
import { getAccessToken } from '@/lib/session/server';

export const metadata: Metadata = { title: 'Create an account', robots: { index: false } };

/**
 * Citizen registration. The same verified flow as sign-in (the API registers a new number once the
 * code is verified and the terms are accepted); someone already signed in goes straight on.
 */
export default async function SignUpPage({ searchParams }: PageProps<'/sign-up'>) {
  const { returnTo } = await searchParams;
  const target = safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined);
  if (await getAccessToken()) redirect(target);

  return (
    <>
      <PageHeader
        title="Create an account"
        description="Register with your mobile number. We send a code by SMS to confirm that the number is yours."
      />
      <SignInFlow returnTo={target} mode="sign-up" />
    </>
  );
}
