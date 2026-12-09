import { isApiError } from '@gp/api-client';
import { type ApiResponse, type Profile } from '@gp/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, PageHeader } from '@gp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { PhotoSection } from '@/features/account/photo-section';
import { type AddressOptions, loadAddressOptions } from '@/features/account/address-options';
import { ProfileForm } from '@/features/account/profile-form';
import { getAccessToken, serverApi } from '@/lib/session/server';

export const metadata: Metadata = { title: 'My profile', robots: { index: false } };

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

/**
 * The signed-in citizen's own profile: photo, personal details, home place and postal address.
 * Signing in is required; the API decides what may be read and changed (only the person's own
 * profile, never their number, roles or account status).
 */
export default async function ProfilePage() {
  const loaded = await load();
  if (loaded.kind === 'signed-out') redirect(`/sign-in?returnTo=${encodeURIComponent('/profile')}`);
  const { profile, address } = loaded;

  return (
    <>
      <PageHeader
        title="My profile"
        description="Your details as the Gram Panchayat sees them. Keep them up to date."
      />
      <div className="flex max-w-3xl flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Profile photo</CardTitle>
            <CardDescription>Optional. Shown only to you.</CardDescription>
          </CardHeader>
          <CardContent>
            <PhotoSection profile={profile} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Personal details</CardTitle>
            <CardDescription>Fields marked as optional can be left empty.</CardDescription>
          </CardHeader>
          <CardContent>
            <ProfileForm
              profile={profile}
              countries={address.countries}
              states={address.states}
              returnTo="/profile"
              mode="edit"
            />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
