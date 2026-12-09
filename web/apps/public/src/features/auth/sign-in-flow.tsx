'use client';

import { type OtpRequestResult, type RequiredConsent } from '@gp/types';
import { Button, Input } from '@gp/ui';
import { acceptConsents, otpCodeSchema, phoneSchema } from '@gp/validation';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { callSession } from '@gp/api-client';
import {
  afterVerification,
  authPageHref,
  type AuthMode,
  consentsFromError,
  describeError,
  DOCUMENTS,
  type FlowMessage,
  formatWait,
  maskPhone,
  type SignInStep,
  type VerifiedSignIn,
} from './sign-in-logic';

const STEP_TITLES: Record<AuthMode, Record<SignInStep, string>> = {
  'sign-in': {
    phone: 'Sign in with your mobile number',
    code: 'Enter the code',
    consent: 'Accept the terms to continue',
    existing: 'You are signed in',
  },
  'sign-up': {
    phone: 'Enter your mobile number',
    code: 'Enter the code',
    consent: 'Accept the terms to create your account',
    existing: 'You already have an account',
  },
};

/**
 * Citizen sign-in and sign-up (one flow at the API): mobile number → SMS code → (when the API asks for
 * it) acceptance of the current legal documents, sent with the same code; a new number is registered at
 * that point. `mode` only changes the wording, the link to the other page, and, on sign-up, the notice
 * for a number that already had an account. Tokens never reach this component: the session endpoints
 * keep them in HttpOnly cookies.
 */
export function SignInFlow({ returnTo, mode = 'sign-in' }: { returnTo: string; mode?: AuthMode }) {
  const router = useRouter();
  const [next, setNext] = useState('');
  const [step, setStep] = useState<SignInStep>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [documents, setDocuments] = useState<RequiredConsent[]>([]);
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<FlowMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  // Move focus to the step heading when the step changes (not on first load).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  // Resend countdown.
  useEffect(() => {
    if (resendAt === 0) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= resendAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [resendAt]);

  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));

  function show(error: FlowMessage, at: SignInStep) {
    if (error.restart) {
      setStep('phone');
      setCode('');
      setMessage({ ...error, field: 'form' });
      return;
    }
    setMessage(error.field === 'consent' && at !== 'consent' ? { ...error, field: 'form' } : error);
  }

  async function requestCode(event?: FormEvent) {
    event?.preventDefault();
    const parsed = phoneSchema.safeParse(phone);
    if (!parsed.success) {
      setMessage({ field: 'phone', message: 'Enter a valid 10-digit Indian mobile number.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await callSession<OtpRequestResult>('/session/otp/request', {
      body: { phone: parsed.data },
    });
    setBusy(false);
    if (!result.ok) {
      show(describeError(result.error, 'phone'), 'phone');
      return;
    }
    const sentAt = Date.now();
    setCode('');
    setNow(sentAt);
    setResendAt(sentAt + result.data.resendAfter * 1000);
    setStep('code');
  }

  async function verify(consents?: ReturnType<typeof acceptConsents>) {
    setBusy(true);
    setMessage(null);
    const result = await callSession<VerifiedSignIn>('/session/otp/verify', {
      body: { phone, code, returnTo, ...(consents ? { consents } : {}) },
    });
    if (result.ok) {
      const outcome = afterVerification(mode, result.data);
      if (outcome.step === 'existing') {
        // Signed in to the existing account; say so instead of pretending to have created one.
        setBusy(false);
        setNext(outcome.next);
        setStep('existing');
        router.refresh();
        return;
      }
      // Leave busy on while navigating; refresh so no cached page shows the signed-out state.
      router.replace(outcome.next);
      router.refresh();
      return;
    }
    setBusy(false);
    const required = consentsFromError(result.error);
    if (required) {
      setDocuments(required);
      setAccepted({});
      setStep('consent');
      if (step === 'consent') setMessage(describeError(result.error, 'consent'));
      return;
    }
    show(describeError(result.error, step), step);
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    if (!otpCodeSchema.safeParse(code).success) {
      setMessage({ field: 'code', message: 'Enter the 6-digit code from the SMS.' });
      return;
    }
    void verify();
  }

  function submitConsent(event: FormEvent) {
    event.preventDefault();
    if (!documents.every((d) => accepted[d.purpose])) {
      setMessage({ field: 'consent', message: 'Please accept every document to continue.' });
      return;
    }
    void verify(acceptConsents(documents));
  }

  const formMessage = message?.field === 'form' || message?.field === 'consent' ? message.message : null;

  return (
    <section aria-labelledby="sign-in-step" className="mx-auto w-full max-w-md">
      <h2
        id="sign-in-step"
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold text-fg focus:outline-none"
      >
        {STEP_TITLES[mode][step]}
      </h2>

      <div role="alert" aria-live="assertive" className="mt-4 empty:hidden">
        {formMessage ? (
          <p className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800">
            {formMessage}
          </p>
        ) : null}
      </div>

      {step === 'phone' ? (
        <form onSubmit={(event) => void requestCode(event)} noValidate className="mt-6 flex flex-col gap-4">
          <Input
            label="Mobile number"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            required
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            hint="We will send a 6-digit code by SMS. Indian numbers may leave out +91."
            error={message?.field === 'phone' ? message.message : undefined}
          />
          <Button type="submit" loading={busy} size="lg">
            Send code
          </Button>
          <p className="text-center text-sm text-fg-muted">
            {mode === 'sign-in' ? 'New to Gram Panchayat? ' : 'Already have an account? '}
            <Link
              href={authPageHref(mode === 'sign-in' ? 'sign-up' : 'sign-in', returnTo)}
              className="font-medium text-primary-700 underline"
            >
              {mode === 'sign-in' ? 'Create an account' : 'Sign in'}
            </Link>
          </p>
        </form>
      ) : null}

      {step === 'existing' ? (
        <div className="mt-6 flex flex-col gap-4">
          <p
            className="rounded-field border border-primary-200 bg-primary-50 px-3 py-2 text-sm text-fg"
            role="status"
          >
            The number {maskPhone(phone)} is already registered, so no new account was created. You are now
            signed in to your existing account.
          </p>
          <Button size="lg" onClick={() => router.replace(next)}>
            Continue
          </Button>
        </div>
      ) : null}

      {step === 'code' ? (
        <form onSubmit={submitCode} noValidate className="mt-6 flex flex-col gap-4">
          <p className="text-sm text-fg-muted">We sent a code by SMS to {maskPhone(phone)}.</p>
          <Input
            label="6-digit code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            error={message?.field === 'code' ? message.message : undefined}
          />
          <Button type="submit" loading={busy} size="lg">
            Verify and continue
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setStep('phone');
                setMessage(null);
              }}
            >
              Change number
            </Button>
            <Button variant="outline" disabled={busy || resendIn > 0} onClick={() => void requestCode()}>
              {resendIn > 0 ? `Resend code in ${formatWait(resendIn)}` : 'Resend code'}
            </Button>
          </div>
        </form>
      ) : null}

      {step === 'consent' ? (
        <form onSubmit={submitConsent} noValidate className="mt-6 flex flex-col gap-4">
          <p className="text-sm text-fg-muted">
            Before you continue, please read and accept the following. Your code stays valid while you do.
          </p>
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">Documents to accept</legend>
            {documents.map((document) => {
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
                    onChange={(e) =>
                      setAccepted((prev) => ({ ...prev, [document.purpose]: e.target.checked }))
                    }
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
          <Button type="submit" loading={busy} size="lg">
            Accept and continue
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setStep('phone');
              setMessage(null);
            }}
          >
            Cancel
          </Button>
        </form>
      ) : null}
    </section>
  );
}
