'use client';

import { Button, buttonClasses } from '@gp/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { callSession } from '@gp/api-client';

/**
 * "Sign in", or "My profile" and "Sign out", in the header. Asks /session/status after the page loads, so pages stay
 * static and cacheable; nothing here grants access (the API checks every call).
 */
export function AccountLink() {
  const pathname = usePathname();
  const router = useRouter();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void callSession<{ signedIn: boolean }>('/session/status', { method: 'GET' }).then((result) => {
      if (active) setSignedIn(result.ok ? result.data.signedIn : false);
    });
    return () => {
      active = false;
    };
  }, [pathname]);

  if (signedIn === null) return null;

  if (!signedIn) {
    const back =
      pathname === '/sign-in' || pathname === '/sign-up' ? '' : `?returnTo=${encodeURIComponent(pathname)}`;
    return (
      <Link href={`/sign-in${back}`} className={buttonClasses({ variant: 'outline', size: 'sm' })}>
        Sign in
      </Link>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {pathname === '/profile' ? null : (
        <Link href="/profile" className={buttonClasses({ variant: 'ghost', size: 'sm' })}>
          My profile
        </Link>
      )}
      <Button
        variant="outline"
        size="sm"
        loading={busy}
        onClick={() => {
          setBusy(true);
          void callSession('/session/sign-out').then(() => {
            setBusy(false);
            setSignedIn(false);
            router.replace('/');
            router.refresh();
          });
        }}
      >
        Sign out
      </Button>
    </div>
  );
}
