'use client';

import { callSession } from '@gp/api-client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * Signs out through this site's session endpoint (the cookies are cleared whatever the API says)
 * and goes to the sign-in page. "Everywhere" ends every sign-in of the account at the API; if
 * that fails the session is kept and the error is returned.
 */
export function useSignOut() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut(everywhere = false): Promise<void> {
    setBusy(true);
    setFailed(false);
    const result = await callSession(everywhere ? '/session/sign-out-everywhere' : '/session/sign-out');
    if (!result.ok && everywhere && result.status !== 401) {
      setBusy(false);
      setFailed(true);
      return;
    }
    router.replace('/sign-in');
    router.refresh();
  }

  return { signOut, busy, failed };
}
