'use client';

import { callSession } from '@gp/api-client';
import { type RequiredConsent } from '@gp/types';
import { Button } from '@gp/ui';
import { acceptConsents } from '@gp/validation';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { useSignOut } from './use-sign-out';
import { DOCUMENTS, describeConsentError } from './sign-in-logic';

/**
 * Acceptance of the current legal documents by the signed-in official (POST /session/consents,
 * recorded by the API under their own account). The versions come from the API, never the page.
 */
export function ConsentForm({ required, returnTo }: { required: RequiredConsent[]; returnTo: string }) {
  const router = useRouter();
  const { signOut, busy: signingOut } = useSignOut();
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!required.every((d) => accepted[d.purpose])) {
      setMessage('Please accept every document to continue.');
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await callSession('/session/consents', { body: { consents: acceptConsents(required) } });
    if (result.ok) {
      router.replace(returnTo);
      router.refresh();
      return;
    }
    setBusy(false);
    const failure = describeConsentError(result.error);
    if (failure.kind === 'sign-in') {
      router.replace(returnTo === '/' ? '/sign-in' : `/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    setMessage(failure.message);
    // New versions: reload the page so it lists what the API asks for now.
    if (failure.kind === 'reload') router.refresh();
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex max-w-xl flex-col gap-4">
      <div role="alert" aria-live="assertive" className="empty:hidden">
        {message ? (
          <p className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800">
            {message}
          </p>
        ) : null}
      </div>
      <fieldset className="flex flex-col gap-3">
        <legend className="sr-only">Documents to accept</legend>
        {required.map((document) => {
          const info = DOCUMENTS[document.purpose] ?? {
            title: document.purpose,
            href: '/legal/terms-of-service',
          };
          const id = `consent-${document.purpose}`;
          return (
            <div key={document.purpose} className="flex items-start gap-3">
              <input
                id={id}
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-primary-600"
                checked={accepted[document.purpose] ?? false}
                onChange={(e) => setAccepted((prev) => ({ ...prev, [document.purpose]: e.target.checked }))}
              />
              <label htmlFor={id} className="text-sm text-fg">
                I have read and accept the{' '}
                <Link href={info.href} target="_blank" className="font-medium text-primary-700 underline">
                  {info.title}
                </Link>{' '}
                (version {document.version}).
              </label>
            </div>
          );
        })}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} disabled={signingOut}>
          Accept and continue
        </Button>
        <Button variant="ghost" loading={signingOut} disabled={busy} onClick={() => void signOut()}>
          Sign out instead
        </Button>
      </div>
    </form>
  );
}
