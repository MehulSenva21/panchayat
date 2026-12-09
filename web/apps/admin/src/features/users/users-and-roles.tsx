'use client';

import { callSession } from '@gp/api-client';
import {
  type AppointmentResult,
  type AssignableRole,
  type PersonLookup,
  type RoleAssignmentSummary,
  type ScopeLevel,
} from '@gp/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  Input,
  Select,
  Textarea,
  useUnsavedChanges,
  PlacePicker,
} from '@gp/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { ROLE_LABELS, scopeLabel } from '@/features/profile/profile-logic';
import {
  type AppointErrors,
  type AppointValues,
  appointmentBody,
  departmentOptionsQuery,
  describeAppointError,
  describeFindError,
  describeRevokeError,
  emptyAppointment,
  needsDepartment,
  offeredRoles,
  validateAppointment,
} from './users-logic';

const LEVEL_NAMES: Record<ScopeLevel, string> = {
  NATIONAL: 'All of India',
  STATE: 'State',
  DISTRICT: 'District',
  TALUKA: 'Taluka',
  PANCHAYAT: 'Gram Panchayat',
};

const signInPath = `/sign-in?returnTo=${encodeURIComponent('/users')}`;

/**
 * Users & Roles: find a person by mobile number and see their active roles; revoke a role (with a
 * reason); appoint an official by mobile number. The page offers only what this administrator may
 * appoint, but that is a convenience: the API checks every appointment and revocation, its scope
 * and the person's account, and records it in the audit log.
 */
export function UsersAndRoles({
  assignable,
  canFind,
  canAppoint,
}: {
  assignable: AssignableRole[];
  canFind: boolean;
  canAppoint: boolean;
}) {
  const router = useRouter();
  const roles = offeredRoles(assignable);

  // --- find ---
  const [phone, setPhone] = useState('');
  const [finding, setFinding] = useState(false);
  const [person, setPerson] = useState<PersonLookup | null>(null);
  const [findError, setFindError] = useState<string | null>(null);
  const [notFoundPhone, setNotFoundPhone] = useState<string | null>(null);

  async function find(number: string) {
    setFinding(true);
    setFindError(null);
    setNotFoundPhone(null);
    const result = await callSession<PersonLookup>('/session/people/find', { body: { phone: number } });
    setFinding(false);
    if (result.ok) {
      setPerson(result.data);
      return;
    }
    setPerson(null);
    const view = describeFindError(result.error.code);
    if (view.signIn) router.replace(signInPath);
    setFindError(view.message);
    if (view.notFound) setNotFoundPhone(number);
  }

  function onFind(event: FormEvent) {
    event.preventDefault();
    const number = phone.trim();
    if (!/^\+?[\d\s()-]{6,20}$/.test(number)) {
      setFindError('Enter a valid mobile number.');
      setPerson(null);
      return;
    }
    void find(number);
  }

  // --- revoke ---
  const [revoking, setRevoking] = useState<RoleAssignmentSummary | null>(null);
  const [reason, setReason] = useState('');
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function revoke(event: FormEvent) {
    event.preventDefault();
    if (!revoking || !person) return;
    const text = reason.trim();
    if (text.length < 3) {
      setRevokeError('Give a reason (at least 3 characters).');
      return;
    }
    setRevokeBusy(true);
    const result = await callSession(`/session/role-assignments/${revoking.id}/revoke`, {
      body: { reason: text },
    });
    setRevokeBusy(false);
    if (!result.ok) {
      if (
        ['SESSION_INVALID', 'UNAUTHENTICATED', 'REFRESH_TOKEN_REUSED', 'ACCOUNT_SUSPENDED'].includes(
          result.error.code,
        )
      )
        router.replace(signInPath);
      setRevokeError(describeRevokeError(result.error.code));
      return;
    }
    setNotice(`${ROLE_LABELS[revoking.role]} was revoked.`);
    setRevoking(null);
    setReason('');
    await find(person.phone);
  }

  // --- appoint ---
  const [values, setValues] = useState<AppointValues>(() => emptyAppointment());
  const [errors, setErrors] = useState<AppointErrors>({});
  const [appointBusy, setAppointBusy] = useState(false);
  const [appointed, setAppointed] = useState<AppointmentResult | null>(null);
  const dirty = Boolean(values.phone.trim() || values.fullName.trim() || values.role);
  useUnsavedChanges(dirty && !appointBusy);

  const levelsForRole = roles.find((r) => r.role === values.role)?.scopeLevels ?? [];

  // Departments that may work at the chosen place (department officers only).
  type DepartmentOption = { id: string; code: string; level: string; displayName: string | null };
  const departmentQuery =
    needsDepartment(values.role) &&
    values.scopeLevel &&
    values.scopeLevel !== 'NATIONAL' &&
    values.places[values.scopeLevel]
      ? departmentOptionsQuery(values.places)
      : null;
  const [departments, setDepartments] = useState<{
    query: string;
    options: DepartmentOption[] | null;
  } | null>(null);
  useEffect(() => {
    if (departmentQuery === null) return;
    let alive = true;
    void callSession<DepartmentOption[]>(`/session/departments/options?${departmentQuery}`, {
      method: 'GET',
    }).then((res) => {
      if (alive) setDepartments({ query: departmentQuery, options: res.ok ? res.data : null });
    });
    return () => {
      alive = false;
    };
  }, [departmentQuery]);
  const departmentList = departments?.query === departmentQuery ? departments.options : undefined;

  function set(patch: Partial<AppointValues>) {
    setAppointed(null);
    setValues((prev) => ({ ...prev, ...patch }));
  }

  function onRole(role: string) {
    const levels = roles.find((r) => r.role === role)?.scopeLevels ?? [];
    set({
      role: role as AppointValues['role'],
      scopeLevel: levels.length === 1 ? levels[0] : '',
      departmentId: '',
    });
  }

  function startAppointing(number: string) {
    setValues(emptyAppointment(number));
    setErrors({});
    setAppointed(null);
    document.getElementById('appoint-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function appoint(event: FormEvent) {
    event.preventDefault();
    const found = validateAppointment(values);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setAppointBusy(true);
    const result = await callSession<AppointmentResult>('/session/officials', {
      body: appointmentBody(values),
    });
    setAppointBusy(false);
    if (result.ok) {
      setAppointed(result.data);
      const number = values.phone.trim();
      setValues(emptyAppointment());
      setErrors({});
      if (canFind) {
        setPhone(number);
        await find(number);
      }
      return;
    }
    const view = describeAppointError(result.error.code);
    setErrors(view.errors);
    if (view.signIn) router.replace(signInPath);
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      {canFind ? (
        <Card className="h-fit min-w-0">
          <CardHeader>
            <CardTitle>Find a person</CardTitle>
            <CardDescription>
              By mobile number. Only people in the area you administer are shown.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <form onSubmit={onFind} className="flex flex-wrap items-end gap-3" noValidate>
              <Input
                label="Mobile number"
                name="find-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                maxLength={20}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="min-w-48 flex-1"
              />
              <Button type="submit" loading={finding}>
                Find
              </Button>
            </form>
            <div role="status" aria-live="polite" className="flex flex-col gap-2 empty:hidden">
              {notice ? (
                <p className="rounded-field border border-success-600 bg-success-50 px-3 py-2 text-sm text-success-800">
                  {notice}
                </p>
              ) : null}
              {findError ? <p className="text-sm text-fg-muted">{findError}</p> : null}
            </div>
            {notFoundPhone && canAppoint && roles.length > 0 ? (
              <Button variant="outline" className="self-start" onClick={() => startAppointing(notFoundPhone)}>
                Appoint this number as an official
              </Button>
            ) : null}
            {person ? (
              <section aria-labelledby="person-heading" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 id="person-heading" className="text-base font-semibold text-fg">
                    {person.fullName ?? 'Name not given'}
                  </h3>
                  {person.status !== 'ACTIVE' ? (
                    <Badge tone="danger">{person.status === 'SUSPENDED' ? 'Suspended' : 'Deleted'}</Badge>
                  ) : null}
                </div>
                <p className="text-sm text-fg-muted">{person.phone}</p>
                {person.roleAssignments.length === 0 ? (
                  <p className="text-sm text-fg-muted">No roles: this person uses the citizen site only.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-border">
                    {person.roleAssignments.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="flex flex-wrap items-center gap-2 text-sm">
                          <Badge tone="primary">{ROLE_LABELS[a.role]}</Badge>
                          <span className="text-fg-muted">{scopeLabel(a.scopeLevel, a.scopeName)}</span>
                        </span>
                        {canAppoint ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRevoking(a);
                              setReason('');
                              setRevokeError(null);
                              setNotice(null);
                            }}
                          >
                            Revoke
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                {canAppoint && roles.length > 0 && person.status === 'ACTIVE' ? (
                  <Button
                    variant="outline"
                    className="self-start"
                    onClick={() => startAppointing(person.phone)}
                  >
                    Give this person a role
                  </Button>
                ) : null}
              </section>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {canAppoint ? (
        <Card className="h-fit min-w-0">
          <CardHeader>
            <CardTitle id="appoint-heading">Appoint an official</CardTitle>
            <CardDescription>
              The official signs in to this site with their mobile number and an SMS code. A number with no
              account gets one; a citizen keeps their account and their own name.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {roles.length === 0 ? (
              <p className="text-sm text-fg-muted">There are no roles you can appoint.</p>
            ) : (
              <form onSubmit={(e) => void appoint(e)} className="flex flex-col gap-4" noValidate>
                <div role="status" aria-live="polite" className="empty:hidden">
                  {appointed ? (
                    <p className="rounded-field border border-success-600 bg-success-50 px-3 py-2 text-sm text-success-800">
                      {ROLE_LABELS[appointed.assignment.role]} appointed:{' '}
                      {appointed.user.fullName ?? appointed.user.phone}
                      {appointed.accountCreated ? ' (new account created)' : ''}.
                    </p>
                  ) : null}
                </div>
                <div role="alert" className="empty:hidden">
                  {errors.form ? (
                    <p className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800">
                      {errors.form}
                    </p>
                  ) : null}
                </div>
                <Input
                  label="Mobile number"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  required
                  maxLength={20}
                  value={values.phone}
                  onChange={(e) => set({ phone: e.target.value })}
                  error={errors.phone}
                />
                <Input
                  label="Full name"
                  name="fullName"
                  autoComplete="off"
                  maxLength={150}
                  value={values.fullName}
                  onChange={(e) => set({ fullName: e.target.value })}
                  hint="Needed only if this number has no account yet. An existing account keeps its own name."
                  error={errors.fullName}
                />
                <Select
                  label="Role"
                  name="role"
                  required
                  value={values.role}
                  onChange={(e) => onRole(e.target.value)}
                  error={errors.role}
                >
                  <option value="">Choose a role</option>
                  {roles.map((r) => (
                    <option key={r.role} value={r.role}>
                      {ROLE_LABELS[r.role]}
                    </option>
                  ))}
                </Select>
                {values.role ? (
                  <Select
                    label="Applies to"
                    name="scopeLevel"
                    required
                    value={values.scopeLevel}
                    onChange={(e) => {
                      set({ scopeLevel: e.target.value as ScopeLevel, places: {}, departmentId: '' });
                    }}
                    error={errors.scopeLevel}
                  >
                    <option value="">Choose a level</option>
                    {levelsForRole.map((l) => (
                      <option key={l} value={l}>
                        {LEVEL_NAMES[l]}
                      </option>
                    ))}
                  </Select>
                ) : null}
                {values.scopeLevel && values.scopeLevel !== 'NATIONAL' ? (
                  <PlacePicker
                    depth={values.scopeLevel}
                    value={values.places}
                    required
                    name="place"
                    error={errors.place}
                    onChange={(places) => set({ places, departmentId: '' })}
                  />
                ) : null}
                {departmentQuery !== null ? (
                  <Select
                    label="Department"
                    name="departmentId"
                    required
                    value={values.departmentId}
                    onChange={(e) => set({ departmentId: e.target.value })}
                    disabled={!departmentList}
                    hint={
                      departmentList === null
                        ? 'The departments could not be loaded. Choose the place again to retry.'
                        : departmentList?.length === 0
                          ? 'No active department works here yet. Add one in Department Management.'
                          : 'Active departments working at this place.'
                    }
                    error={errors.department}
                  >
                    <option value="">
                      {departmentList === undefined ? 'Loading…' : 'Choose a department'}
                    </option>
                    {(departmentList ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.displayName ?? d.code}
                      </option>
                    ))}
                  </Select>
                ) : null}
                <Button type="submit" loading={appointBusy} className="self-start">
                  Appoint
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Dialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Revoke role"
        description={
          revoking && person
            ? `${ROLE_LABELS[revoking.role]} (${scopeLabel(revoking.scopeLevel, revoking.scopeName)}) of ${
                person.fullName ?? person.phone
              }. Their access changes at once.`
            : undefined
        }
      >
        <form onSubmit={(e) => void revoke(e)} className="flex flex-col gap-4" noValidate>
          <Textarea
            label="Reason"
            name="reason"
            required
            maxLength={300}
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            hint="Recorded in the audit log."
            error={revokeError ?? undefined}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRevoking(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={revokeBusy}>
              Revoke
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
