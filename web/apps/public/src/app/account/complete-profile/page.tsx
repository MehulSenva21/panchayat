import { isApiError } from '@gp/api-client';
import { type ApiResponse, type Profile } from '@gp/types';
import { PageHeader } from '@gp/ui';
import { safeReturnTo } from '@gp/validation';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { type AddressOptions, loadAddressOptions } from '@/features/account/address-options';
import { ProfileForm } from '@/features/account/profile-form';
import { getAccessToken, serverApi } from '@/lib/session/server';

export const metadata: Metadata = { title: 'Complete your profile', robots: { index: false } };

type Loaded = { kind: 'ok'; profile: Profile; address: AddressOptions } | { kind: 'signed-out' };

async function load(): Promise<Loaded> {
  if (!(await getAccessToken())) return { kind: 'signed-out' };
  const api = await serverApi();
  try {
    const [profile, address] = await Promise.all([
      api.get<ApiResponse<Profile>>('/citizen/me'),
      loadAddressOptions(api),
    ]);
    return { kind: 'ok', profile: profile.data, address };
  } catch (error) {
    if (isApiError(error) && (error.isUnauthenticated || error.isSessionTerminal))
      return { kind: 'signed-out' };
    throw error;
  }
}

/** After registration (or for anyone without a name yet): name and home Panchayat. */
export default async function CompleteProfilePage({ searchParams }: PageProps<'/account/complete-profile'>) {
  const { returnTo } = await searchParams;
  const target = safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined);
  const loaded = await load();
  if (loaded.kind === 'signed-out') {
    const self = `/account/complete-profile${target === '/' ? '' : `?returnTo=${encodeURIComponent(target)}`}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(self)}`);
  }

  return (
    <>
      <PageHeader
        title="Complete your profile"
        description="Tell us your name and, if you like, your village. You can change these later."
      />
      <ProfileForm
        profile={loaded.profile}
        countries={loaded.address.countries}
        states={loaded.address.states}
        returnTo={target}
      />
    </>
  );
}
