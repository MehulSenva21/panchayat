import { EmptyState, ErrorState, buttonClasses } from '@gp/ui';
import { ShieldOff } from 'lucide-react';
import Link from 'next/link';
import { SignOutButton } from './sign-out-button';

/** Signed in, but the account no longer has any administrative permission (e.g. role revoked). */
export function NoAdminAccess() {
  return (
    <EmptyState
      icon={<ShieldOff />}
      title="No administrative access"
      description="Your account does not have access to the administration website. If you should have access, ask your administrator."
      action={<SignOutButton />}
    />
  );
}

/** A section this official's permissions do not cover. The API would refuse its data anyway. */
export function SectionNotAllowed() {
  return (
    <EmptyState
      icon={<ShieldOff />}
      title="You do not have access to this section"
      description="Your role does not include this part of the administration. If you need it, ask your administrator."
      action={
        <Link href="/" className={buttonClasses({ variant: 'outline' })}>
          Go to the dashboard
        </Link>
      }
    />
  );
}

/** The API could not be reached or failed: nothing is shown rather than guessing. */
export function ServiceUnavailable({ retryHref }: { retryHref: string }) {
  return (
    <ErrorState
      title="The administration service is not available"
      description="Please try again in a moment."
      action={
        <a href={retryHref} className={buttonClasses({ variant: 'outline' })}>
          Try again
        </a>
      }
    />
  );
}
