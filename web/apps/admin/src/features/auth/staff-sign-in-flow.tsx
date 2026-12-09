'use client';

import { callSession } from '@gp/api-client';
import { type OtpRequestResult } from '@gp/types';
import { Button, Input } from '@gp/ui';
import { otpCodeSchema, phoneSchema } from '@gp/validation';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  describeStaffSignInError,
  destinationAfterStaffSignIn,
  type FlowMessage,
  formatWait,
  maskPhone,
  type StaffSignInStep,
  type StaffVerified,
} from './sign-in-logic';

const STEP_TITLES: Record<StaffSignInStep, string> = {
  phone: 'Your mobile number',
  code: 'Enter the code',
};

/**
 * Administration sign-in: mobile number → SMS code. The API accepts only active officials and
 * never registers anyone. Tokens never reach this component: the session endpoints keep them in
 * HttpOnly cookies.
 */
export function StaffSignInFlow({ returnTo }: { returnTo: string }) {
  const router = useRouter();
  const [step, setStep] = useState<StaffSignInStep>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<FlowMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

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

  function show(error: FlowMessage) {
    if (error.restart) {
      setStep('phone');
      setCode('');
      setMessage({ ...error, field: 'form' });
      return;
    }
    setMessage(error);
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
      show(describeStaffSignInError(result.error, 'phone'));
      return;
    }
    const sentAt = Date.now();
    setCode('');
    setNow(sentAt);
    setResendAt(sentAt + result.data.resendAfter * 1000);
    setStep('code');
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!otpCodeSchema.safeParse(code).success) {
      setMessage({ field: 'code', message: 'Enter the 6-digit code from the SMS.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await callSession<StaffVerified>('/session/otp/verify', {
      body: { phone, code, returnTo },
    });
    if (result.ok) {
      // Leave busy on while navigating; refresh so no cached page shows the signed-out state.
      router.replace(destinationAfterStaffSignIn(result.data));
      router.refresh();
      return;
    }
    setBusy(false);
    show(describeStaffSignInError(result.error, 'code'));
  }

  const formMessage = message?.field === 'form' ? message.message : null;

  return (
    <section aria-labelledby="sign-in-step" className="w-full max-w-md">
      <h2
        id="sign-in-step"
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold text-fg focus:outline-none"
      >
        {STEP_TITLES[step]}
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
        </form>
      ) : (
        <form onSubmit={(event) => void verify(event)} noValidate className="mt-6 flex flex-col gap-4">
          <p className="text-sm text-fg-muted">
            If this number is registered for administration, a code was sent to {maskPhone(phone)}.
          </p>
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
            Sign in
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
      )}
    </section>
  );
}
