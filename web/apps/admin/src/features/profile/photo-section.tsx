'use client';

import { type Profile } from '@gp/types';
import { ProfilePhotoEditor } from '@gp/ui';
import { PROFILE_PHOTO } from '@gp/validation';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** The official's own profile photo, through this site's session endpoint /session/profile/photo. */
export function PhotoSection({ profile }: { profile: Profile }) {
  const router = useRouter();
  const [version, setVersion] = useState(profile.photo?.updatedAt ?? null);
  return (
    <ProfilePhotoEditor<Profile>
      endpoint="/session/profile/photo"
      version={version}
      name={profile.fullName}
      accept={PROFILE_PHOTO.types}
      maxBytes={PROFILE_PHOTO.maxBytes}
      onChanged={(updated) => {
        setVersion(updated.photo?.updatedAt ?? null);
        router.refresh();
      }}
      onSignedOut={() => router.replace(`/sign-in?returnTo=${encodeURIComponent('/profile')}`)}
    />
  );
}
