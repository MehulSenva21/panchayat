'use client';

import { callSession } from '@gp/api-client';
import { type Profile } from '@gp/types';
import { Badge, Button, Input, Select, useUnsavedChanges } from '@gp/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import {
  describeOfficialError,
  isOfficialDirty,
  officialPatch,
  officialValues,
  type OfficialProfileErrors,
  type OfficialProfileValues,
  validateOfficial,
} from './profile-logic';

/**
 * An official's own details: name, email and gender, saved with PATCH /session/profile. The mobile
 * number is shown read-only (it is the sign-in identity). Nothing here can change roles,
 * permissions or scope: the API refuses those fields.
 */
export function OfficialProfileForm({ profile }: { profile: Profile }) {
  const router = useRouter();
  const [saved, setSaved] = useState(profile);
  const [values, setValues] = useState<OfficialProfileValues>(() => officialValues(profile));
  const [errors, setErrors] = useState<OfficialProfileErrors>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dirty = isOfficialDirty(values, saved);
  useUnsavedChanges(dirty && !busy);

  const set = (patch: Partial<OfficialProfileValues>) => {
    setNotice(null);
    setValues((prev) => ({ ...prev, ...patch }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    const found = validateOfficial(values, saved);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    const result = await callSession<Profile>('/session/profile', {
      method: 'PATCH',
      body: officialPatch(values, saved),
    });
    setBusy(false);
    if (result.ok) {
      setSaved(result.data);
      setValues(officialValues(result.data));
      setNotice('Your profile has been saved.');
      router.refresh();
      return;
    }
    const problem = describeOfficialError(result.error);
    setErrors(problem.errors);
    if (problem.signIn) router.replace(`/sign-in?returnTo=${encodeURIComponent('/profile')}`);
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex max-w-xl flex-col gap-5">
      <div role="alert" aria-live="assertive" className="empty:hidden">
        {errors.form ? (
          <p className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800">
            {errors.form}
          </p>
        ) : null}
      </div>
      <div role="status" aria-live="polite" className="empty:hidden">
        {notice ? (
          <p className="rounded-field border border-success-600 bg-success-50 px-3 py-2 text-sm text-success-800">
            {notice}
          </p>
        ) : null}
      </div>

      <Input
        label="Full name"
        name="fullName"
        autoComplete="name"
        required
        maxLength={150}
        value={values.fullName}
        onChange={(e) => set({ fullName: e.target.value })}
        error={errors.fullName}
      />
      <Input
        label="Mobile number"
        name="phone"
        type="tel"
        value={saved.phone}
        readOnly
        aria-readonly="true"
        className="bg-surface-muted"
        hint="You sign in with this number, so it cannot be changed here."
      />
      <div className="flex flex-col gap-1.5">
        <Input
          label="Email (optional)"
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          value={values.email}
          onChange={(e) => set({ email: e.target.value })}
          error={errors.email}
          hint="Not verified: it is not used for anything that needs a confirmed address yet."
        />
        {saved.email && values.email.trim().toLowerCase() === saved.email ? (
          <Badge tone="warning" className="self-start">
            Not verified
          </Badge>
        ) : null}
      </div>
      <Select
        label="Gender (optional)"
        name="gender"
        value={values.gender}
        onChange={(e) => set({ gender: e.target.value as OfficialProfileValues['gender'] })}
        error={errors.gender}
      >
        <option value="">Not stated</option>
        <option value="FEMALE">Female</option>
        <option value="MALE">Male</option>
        <option value="OTHER">Other</option>
        <option value="UNDISCLOSED">Prefer not to say</option>
      </Select>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={busy} disabled={!dirty}>
          Save changes
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={!dirty || busy}
          onClick={() => {
            setValues(officialValues(saved));
            setErrors({});
          }}
        >
          Discard changes
        </Button>
        {dirty && !busy ? <span className="text-sm text-fg-muted">You have unsaved changes.</span> : null}
      </div>
    </form>
  );
}
