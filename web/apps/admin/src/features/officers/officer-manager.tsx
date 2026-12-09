'use client';

import { callSession } from '@gp/api-client';
import { PROFILE_PHOTO } from '@gp/validation';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Pagination,
  PlacePicker,
  ProfilePhotoEditor,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  publicPlaceLoader,
  useUnsavedChanges,
} from '@gp/ui';
import { type PlaceSelection } from '@gp/ui/places';
import { BadgeCheck, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import {
  type DepartmentOption,
  EMPLOYMENT_LABELS,
  EMPLOYMENT_TYPES,
  type HistoryEntry,
  JURISDICTION_LEVELS,
  type JurisdictionLevel,
  LEVEL_LABELS,
  OFFICER_STATUSES,
  type OfficerFilters,
  type OfficerFormErrors,
  type OfficerFormValues,
  type OfficerRow,
  type OfficerStatus,
  type OfficerTypeRow,
  STATUS_LABELS,
  type TransferErrors,
  type TransferValues,
  departmentOptionsQuery,
  describeHistory,
  describeOfficerError,
  formValues,
  listQuery,
  officerBody,
  postingLevel,
  transferBody,
  transferValues,
  validateOfficerForm,
  validateTransfer,
} from './officers-logic';

type Page = { data: OfficerRow[]; meta: { page: number; totalPages: number; total: number } };
type Editing = { mode: 'create' } | { mode: 'edit'; row: OfficerRow };

const SIGN_IN = `/sign-in?returnTo=${encodeURIComponent('/officers')}`;
const SIGNED_OUT = ['SESSION_INVALID', 'UNAUTHENTICATED'];
const date = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const photoUrl = (row: OfficerRow) =>
  `/session/officers/${row.id}/photo?v=${encodeURIComponent(row.updatedAt)}`;
const STATUS_TONE: Record<OfficerStatus, 'success' | 'warning' | 'neutral'> = {
  ACTIVE: 'success',
  ON_LEAVE: 'warning',
  INACTIVE: 'neutral',
  RETIRED: 'neutral',
};

/** Departments that may work at the chosen place (null query: nothing to load). */
function useDepartmentOptions(query: string | null): DepartmentOption[] | null | undefined {
  const [state, setState] = useState<{ query: string; options: DepartmentOption[] | null } | null>(null);
  useEffect(() => {
    if (query === null) return;
    let alive = true;
    void callSession<DepartmentOption[]>(`/session/departments/options?${query}`, { method: 'GET' }).then(
      (res) => {
        if (alive) setState({ query, options: res.ok ? res.data : null });
      },
    );
    return () => {
      alive = false;
    };
  }, [query]);
  return query !== null && state?.query === query ? state.options : undefined;
}

/**
 * Department officers: search and filters, paginated table, details with photo, history and
 * sign-in access, add, edit and transfer. Buttons follow what the API reports per row
 * (`canManage`, `canManageAccess`); the API checks the caller's scope on every change.
 */
export function OfficerManager({ canAdd }: { canAdd: boolean }) {
  const router = useRouter();

  // ----- reference lists -----
  const [types, setTypes] = useState<OfficerTypeRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    void callSession<OfficerTypeRow[]>('/session/officer-types', { method: 'GET' }).then((res) => {
      if (alive) setTypes(res.ok ? res.data : []);
    });
    return () => {
      alive = false;
    };
  }, []);
  const allDepartments = useDepartmentOptions('');

  // ----- list -----
  const [filters, setFilters] = useState<OfficerFilters>({
    search: '',
    status: 'all',
    departmentId: '',
    places: {},
  });
  const [searchText, setSearchText] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const requestKey = `${listQuery(filters, page)}#${reload}`;
  const [result, setResult] = useState<{ key: string; page: Page | null; error: string | null } | null>(null);
  const loading = result?.key !== requestKey;

  useEffect(() => {
    let alive = true;
    void callSession<OfficerRow[]>(`/session/officers?${listQuery(filters, page)}`, { method: 'GET' }).then(
      (res) => {
        if (!alive) return;
        if (res.ok) {
          const meta = res.meta ?? { page, totalPages: page, total: res.data.length };
          setResult({ key: requestKey, page: { data: res.data, meta }, error: null });
        } else {
          if (SIGNED_OUT.includes(res.error.code)) router.replace(SIGN_IN);
          setResult({ key: requestKey, page: null, error: res.error.message });
        }
      },
    );
    return () => {
      alive = false;
    };
    // requestKey covers filters, page and reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const [notice, setNotice] = useState<string | null>(null);
  const [viewing, setViewing] = useState<OfficerRow | null>(null);
  const refresh = (next: OfficerRow | null, message?: string) => {
    if (next) setViewing((v) => (v && v.id === next.id ? next : v));
    if (message) setNotice(message);
    setReload((n) => n + 1);
  };

  // ----- add / edit -----
  const [editing, setEditing] = useState<Editing | null>(null);
  const [values, setValues] = useState<OfficerFormValues>(() => formValues(null));
  const [errors, setErrors] = useState<OfficerFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState('');
  const dirty = editing !== null && JSON.stringify(values) !== baseline;
  useUnsavedChanges(dirty && !saving);
  const editingRow = editing?.mode === 'edit' ? editing.row : null;
  const set = (patch: Partial<OfficerFormValues>) => setValues((v) => ({ ...v, ...patch }));

  const formLevel = postingLevel(values.jurisdictionLevel);
  const formDepartments = useDepartmentOptions(
    editing?.mode === 'create' && (formLevel === null || values.places[formLevel])
      ? departmentOptionsQuery(values.places)
      : null,
  );

  function open(next: Editing) {
    const initial = formValues(next.mode === 'edit' ? next.row : null);
    setEditing(next);
    setValues(initial);
    setBaseline(JSON.stringify(initial));
    setErrors({});
    setNotice(null);
  }

  function close() {
    if (dirty && !window.confirm('Discard your changes?')) return;
    setEditing(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const found = validateOfficerForm(values, editingRow);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    const res = await callSession<OfficerRow>(
      editingRow ? `/session/officers/${editingRow.id}` : '/session/officers',
      {
        method: editingRow ? 'PATCH' : 'POST',
        body: officerBody(values, editingRow),
      },
    );
    setSaving(false);
    if (res.ok) {
      setEditing(null);
      refresh(
        res.data,
        `Officer “${res.data.displayName ?? res.data.employeeId}” ${editingRow ? 'saved' : 'added'}.`,
      );
      return;
    }
    const view = describeOfficerError(res.error.code, res.error.message);
    setErrors(view.errors);
    if (view.signIn) router.replace(SIGN_IN);
  }

  const rows = result?.page?.data ?? [];
  const meta = result?.page?.meta;
  const activeTypes = (types ?? []).filter((t) => t.isActive || t.id === values.officerTypeId);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setFilters((f) => ({ ...f, search: searchText }));
            }}
            className="flex flex-wrap items-end gap-3"
            role="search"
          >
            <Input
              label="Search"
              name="search"
              value={searchText}
              maxLength={100}
              onChange={(e) => setSearchText(e.target.value)}
              hint="Name in English or Gujarati, or employee ID"
              className="min-w-56 flex-1"
            />
            <Select
              label="Department"
              name="departmentFilter"
              value={filters.departmentId}
              onChange={(e) => {
                setPage(1);
                setFilters((f) => ({ ...f, departmentId: e.target.value }));
              }}
            >
              <option value="">All departments</option>
              {(allDepartments ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.displayName ?? d.code}
                </option>
              ))}
            </Select>
            <Select
              label="Status"
              name="status"
              value={filters.status}
              onChange={(e) => {
                setPage(1);
                setFilters((f) => ({ ...f, status: e.target.value as OfficerFilters['status'] }));
              }}
            >
              <option value="all">All</option>
              {OFFICER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
            <Button type="submit">Search</Button>
          </form>
          <details open={Object.keys(filters.places).length > 0}>
            <summary className="cursor-pointer text-sm font-medium text-fg">Filter by posting</summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <PlacePicker
                depth="PANCHAYAT"
                value={filters.places}
                load={publicPlaceLoader}
                allowAny
                name="filter"
                onChange={(places) => {
                  setPage(1);
                  setFilters((f) => ({ ...f, places }));
                }}
              />
            </div>
          </details>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="status" aria-live="polite" className="empty:hidden">
          {notice ? (
            <p className="rounded-field border border-success-600 bg-success-50 px-3 py-2 text-sm text-success-800">
              {notice}
            </p>
          ) : null}
        </div>
        {canAdd ? (
          <Button onClick={() => open({ mode: 'create' })} className="ml-auto" disabled={types === null}>
            Add officer
          </Button>
        ) : null}
      </div>

      {loading && !result ? (
        <LoadingState label="Loading officers…" />
      ) : result?.error ? (
        <ErrorState
          title="Officers could not be loaded"
          description="Please try again."
          action={<Button onClick={() => setReload((n) => n + 1)}>Try again</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<UserRound />}
          title="No officers found"
          description={
            filters.search ||
            filters.departmentId ||
            filters.status !== 'all' ||
            Object.keys(filters.places).length > 0
              ? 'Change the search or filters.'
              : 'Add the first officer of your area.'
          }
        />
      ) : (
        <div className="flex flex-col gap-3" aria-busy={loading || undefined}>
          <Table label="Officers">
            <TableHeader>
              <TableRow>
                <TableHead>Officer</TableHead>
                <TableHead>Employee ID</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Posting</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <span className="flex items-center gap-3">
                      {row.hasPhoto ? (
                        // eslint-disable-next-line @next/next/no-img-element -- private, session-checked image
                        <img src={photoUrl(row)} alt="" className="size-9 rounded-full object-cover" />
                      ) : (
                        <UserRound
                          aria-hidden
                          className="size-9 rounded-full bg-surface-muted p-1.5 text-fg-muted"
                        />
                      )}
                      <span>
                        <span className="font-medium text-fg">{row.displayName ?? '—'}</span>
                        <span className="block text-xs text-fg-muted">
                          {row.displayDesignation ?? '—'} · {row.officerType.name ?? row.officerType.code}
                        </span>
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{row.employeeId}</TableCell>
                  <TableCell className="text-sm">{row.department.name ?? row.department.code}</TableCell>
                  <TableCell className="text-sm text-fg-muted">{postingLine(row)}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={STATUS_TONE[row.status]}>{STATUS_LABELS[row.status]}</Badge>
                      {row.account ? (
                        <Badge tone="primary">
                          <BadgeCheck aria-hidden className="size-3" /> Can sign in
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setViewing(row)}>
                        View
                      </Button>
                      {row.canManage ? (
                        <Button variant="ghost" size="sm" onClick={() => open({ mode: 'edit', row })}>
                          Edit
                        </Button>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {meta ? (
            <Pagination
              page={meta.page}
              totalPages={meta.totalPages}
              total={meta.total}
              noun="officers"
              disabled={loading}
              onPage={setPage}
            />
          ) : null}
        </div>
      )}

      {/* Details: photo, profile, sign-in access, transfer, history */}
      <Dialog
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title={viewing ? (viewing.displayName ?? viewing.employeeId) : ''}
        description="Officer details"
        size="lg"
      >
        {viewing ? (
          <Details
            key={`${viewing.id}:${viewing.updatedAt}`}
            row={viewing}
            onChanged={(next, message) => refresh(next, message)}
            onSignedOut={() => router.replace(SIGN_IN)}
          />
        ) : null}
      </Dialog>

      {/* Add / edit */}
      <Dialog
        open={editing !== null}
        onClose={close}
        title={editingRow ? 'Edit officer' : 'Add officer'}
        size="lg"
      >
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4" noValidate>
          <div role="alert" className="empty:hidden">
            {errors.form ? (
              <p className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800">
                {errors.form}
              </p>
            ) : null}
          </div>
          {!editingRow ? (
            <p className="text-sm text-fg-muted">
              This adds the officer&apos;s profile only. It does not create a sign-in account: give sign-in
              access from the officer&apos;s details afterwards, if they need it.
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Name in English"
              name="nameEn"
              maxLength={200}
              value={values.nameEn}
              onChange={(e) => set({ nameEn: e.target.value })}
              error={errors.name}
            />
            <Input
              label="Name in Gujarati"
              name="nameGu"
              lang="gu"
              maxLength={200}
              value={values.nameGu}
              onChange={(e) => set({ nameGu: e.target.value })}
              hint="At least one of the two names is required."
            />
          </div>
          {editingRow ? (
            <p className="text-sm text-fg-muted">
              Employee ID <span className="font-mono">{editingRow.employeeId}</span> ·{' '}
              {editingRow.department.name} · {postingLine(editingRow)}. Use Transfer (in the details) to
              change the department or posting.
            </p>
          ) : (
            <Input
              label="Employee ID"
              name="employeeId"
              required
              maxLength={64}
              value={values.employeeId}
              onChange={(e) => set({ employeeId: e.target.value })}
              hint="Unique, e.g. GJ/RB/2024/0012."
              error={errors.employeeId}
            />
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Officer type"
              name="officerTypeId"
              required
              value={values.officerTypeId}
              onChange={(e) => set({ officerTypeId: e.target.value })}
              error={errors.officerTypeId}
              hint={
                types?.length === 0 ? 'No officer types yet: add them on the Officer types tab.' : undefined
              }
            >
              <option value="">Choose a type</option>
              {activeTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.displayName ?? t.code}
                </option>
              ))}
            </Select>
            <Input
              label="Designation in English"
              name="designationEn"
              maxLength={200}
              value={values.designationEn}
              onChange={(e) => set({ designationEn: e.target.value })}
              error={errors.designation}
            />
            <Input
              label="Designation in Gujarati"
              name="designationGu"
              lang="gu"
              maxLength={200}
              value={values.designationGu}
              onChange={(e) => set({ designationGu: e.target.value })}
            />
          </div>
          {!editingRow ? (
            <fieldset className="flex flex-col gap-4 rounded-card border border-border p-4">
              <legend className="px-1 text-sm font-medium text-fg">Posting</legend>
              <Select
                label="Level"
                name="jurisdictionLevel"
                value={values.jurisdictionLevel}
                onChange={(e) =>
                  set({
                    jurisdictionLevel: e.target.value as JurisdictionLevel,
                    places: {},
                    departmentId: '',
                  })
                }
              >
                {JURISDICTION_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {LEVEL_LABELS[l]}
                  </option>
                ))}
              </Select>
              {formLevel ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <PlacePicker
                    depth={formLevel}
                    value={values.places}
                    load={publicPlaceLoader}
                    required
                    name="posting"
                    error={errors.place}
                    onChange={(places: PlaceSelection) => set({ places, departmentId: '' })}
                  />
                </div>
              ) : null}
              <DepartmentSelect
                options={formDepartments}
                waiting={formLevel !== null && !values.places[formLevel]}
                value={values.departmentId}
                onChange={(departmentId) => set({ departmentId })}
                error={errors.departmentId}
              />
            </fieldset>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Employment"
              name="employmentType"
              value={values.employmentType}
              onChange={(e) => set({ employmentType: e.target.value as OfficerFormValues['employmentType'] })}
            >
              {EMPLOYMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {EMPLOYMENT_LABELS[t]}
                </option>
              ))}
            </Select>
            <Input
              label="Joining date (optional)"
              name="joiningDate"
              type="date"
              value={values.joiningDate}
              onChange={(e) => set({ joiningDate: e.target.value })}
              error={errors.joiningDate}
            />
            {editingRow ? (
              <Select
                label="Status"
                name="officerStatus"
                value={values.status}
                onChange={(e) => set({ status: e.target.value as OfficerStatus })}
                hint={
                  editingRow.account && (values.status === 'INACTIVE' || values.status === 'RETIRED')
                    ? 'Remove the sign-in access first (in the details).'
                    : undefined
                }
              >
                {OFFICER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Office phone (optional)"
              name="officePhone"
              type="tel"
              maxLength={20}
              value={values.officePhone}
              onChange={(e) => set({ officePhone: e.target.value })}
              error={errors.officePhone}
            />
            <Input
              label="Office email (optional)"
              name="officeEmail"
              type="email"
              maxLength={254}
              value={values.officeEmail}
              onChange={(e) => set({ officeEmail: e.target.value })}
              error={errors.officeEmail}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Textarea
              label="Office address in English (optional)"
              name="officeAddressEn"
              rows={2}
              maxLength={2000}
              value={values.officeAddressEn}
              onChange={(e) => set({ officeAddressEn: e.target.value })}
            />
            <Textarea
              label="Office address in Gujarati (optional)"
              name="officeAddressGu"
              lang="gu"
              rows={2}
              maxLength={2000}
              value={values.officeAddressGu}
              onChange={(e) => set({ officeAddressGu: e.target.value })}
            />
            <Textarea
              label="Responsibilities in English (optional)"
              name="responsibilitiesEn"
              rows={3}
              maxLength={2000}
              value={values.responsibilitiesEn}
              onChange={(e) => set({ responsibilitiesEn: e.target.value })}
            />
            <Textarea
              label="Responsibilities in Gujarati (optional)"
              name="responsibilitiesGu"
              lang="gu"
              rows={3}
              maxLength={2000}
              value={values.responsibilitiesGu}
              onChange={(e) => set({ responsibilitiesGu: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editingRow ? 'Save' : 'Add officer'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function DepartmentSelect({
  options,
  waiting,
  value,
  onChange,
  error,
}: {
  options: DepartmentOption[] | null | undefined;
  waiting: boolean;
  value: string;
  onChange: (id: string) => void;
  error?: string;
}) {
  return (
    <Select
      label="Department"
      name="departmentId"
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={waiting || !options}
      error={error}
      hint={
        waiting
          ? 'Choose the posting first.'
          : options === null
            ? 'The departments could not be loaded. Choose the posting again to retry.'
            : options?.length === 0
              ? 'No active department works here. Add one in Department Management.'
              : 'Active departments whose area includes this posting.'
      }
    >
      <option value="">{options === undefined && !waiting ? 'Loading…' : 'Choose a department'}</option>
      {(options ?? []).map((d) => (
        <option key={d.id} value={d.id}>
          {d.displayName ?? d.code}
        </option>
      ))}
    </Select>
  );
}

function Details({
  row,
  onChanged,
  onSignedOut,
}: {
  row: OfficerRow;
  onChanged: (row: OfficerRow, message?: string) => void;
  onSignedOut: () => void;
}) {
  // ----- history -----
  const [history, setHistory] = useState<{ entries: HistoryEntry[] | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void callSession<HistoryEntry[]>(`/session/officers/${row.id}/history`, { method: 'GET' }).then((res) => {
      if (alive) setHistory({ entries: res.ok ? res.data : null });
    });
    return () => {
      alive = false;
    };
  }, [row.id, row.updatedAt]);

  // ----- sign-in access -----
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  async function giveAccess(event: FormEvent) {
    event.preventDefault();
    setAccessBusy(true);
    setAccessError(null);
    const res = await callSession<OfficerRow>(`/session/officers/${row.id}/account`, {
      body: { phone: phone.trim() },
    });
    setAccessBusy(false);
    if (res.ok) {
      setPhone('');
      onChanged(res.data, 'Sign-in access given. The officer signs in with an SMS code on the admin site.');
      return;
    }
    const view = describeOfficerError(res.error.code, res.error.message);
    setAccessError(view.errors.form ?? view.errors.place ?? 'The access could not be given.');
    if (view.signIn) onSignedOut();
  }

  async function removeAccess() {
    setAccessBusy(true);
    setAccessError(null);
    const res = await callSession<OfficerRow>(`/session/officers/${row.id}/account/remove`, {
      body: { reason: reason.trim() },
    });
    setAccessBusy(false);
    if (res.ok) {
      setConfirmRemove(false);
      setReason('');
      onChanged(res.data, 'Sign-in access removed.');
      return;
    }
    const view = describeOfficerError(res.error.code, res.error.message);
    setAccessError(view.errors.form ?? 'The access could not be removed.');
    if (view.signIn) onSignedOut();
  }

  // ----- transfer -----
  const [transfer, setTransfer] = useState<TransferValues | null>(null);
  const [transferErrors, setTransferErrors] = useState<TransferErrors>({});
  const [transferBusy, setTransferBusy] = useState(false);
  const transferLevel = transfer ? postingLevel(transfer.jurisdictionLevel) : null;
  const transferDepartments = useDepartmentOptions(
    transfer && (transferLevel === null || transfer.places[transferLevel])
      ? departmentOptionsQuery(transfer.places)
      : null,
  );
  const setT = (patch: Partial<TransferValues>) => setTransfer((t) => (t ? { ...t, ...patch } : t));

  async function saveTransfer(event: FormEvent) {
    event.preventDefault();
    if (!transfer) return;
    const found = validateTransfer(transfer, row);
    setTransferErrors(found);
    if (Object.keys(found).length > 0) return;
    setTransferBusy(true);
    const res = await callSession<OfficerRow>(`/session/officers/${row.id}/transfer`, {
      body: transferBody(transfer),
    });
    setTransferBusy(false);
    if (res.ok) {
      setTransfer(null);
      onChanged(res.data, `Officer “${res.data.displayName ?? ''}” transferred.`);
      return;
    }
    const view = describeOfficerError(res.error.code, res.error.message);
    setTransferErrors(view.errors);
    if (view.signIn) onSignedOut();
  }

  const items: [string, string | null][] = [
    ['Employee ID', row.employeeId],
    ['Name in English', row.name.en ?? null],
    ['Name in Gujarati', row.name.gu ?? null],
    ['Officer type', row.officerType.name ?? row.officerType.code],
    ['Designation', row.displayDesignation],
    [
      'Department',
      `${row.department.name ?? row.department.code}${row.department.isActive ? '' : ' (inactive)'}`,
    ],
    ['Posting', postingLine(row)],
    ['Status', STATUS_LABELS[row.status]],
    ['Employment', EMPLOYMENT_LABELS[row.employmentType]],
    ['Joining date', row.joiningDate],
    ['Office phone', row.officePhone],
    ['Office email', row.officeEmail],
    ['Office address', row.officeAddress?.en ?? row.officeAddress?.gu ?? null],
    ['Responsibilities', row.responsibilities?.en ?? row.responsibilities?.gu ?? null],
    ['Added by', row.createdBy?.fullName ?? (row.createdBy ? 'An administrator' : null)],
    ['Added', date(row.createdAt)],
    ['Last changed', date(row.updatedAt)],
  ];
  const canTransfer = row.canManage && (row.status === 'ACTIVE' || row.status === 'ON_LEAVE');

  return (
    <div className="flex flex-col gap-6">
      {row.canManage ? (
        <section aria-label="Photo">
          <ProfilePhotoEditor<OfficerRow>
            endpoint={`/session/officers/${row.id}/photo`}
            version={row.hasPhoto ? row.updatedAt : null}
            name={row.displayName}
            accept={PROFILE_PHOTO.types}
            maxBytes={PROFILE_PHOTO.maxBytes}
            onChanged={(next) => onChanged(next)}
            onSignedOut={onSignedOut}
            record={{
              field: 'image',
              noun: 'photo',
              note: "Officer's photo: JPEG, PNG or WebP, up to 5 MB. Seen only by administrators of this area.",
              alt: `Photo of ${row.displayName ?? row.employeeId}`,
            }}
          />
        </section>
      ) : null}

      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {items.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs font-medium text-fg-muted">{k}</dt>
            <dd className="mt-0.5 whitespace-pre-line break-words text-sm text-fg">{v ?? '—'}</dd>
          </div>
        ))}
      </dl>

      {canTransfer && !transfer ? (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => {
            setTransferErrors({});
            setTransfer(transferValues(row));
          }}
        >
          Transfer
        </Button>
      ) : null}
      {transfer ? (
        <form
          onSubmit={(e) => void saveTransfer(e)}
          className="flex flex-col gap-4 rounded-card border border-border p-4"
          noValidate
          aria-labelledby={`transfer-${row.id}`}
        >
          <h3 id={`transfer-${row.id}`} className="text-sm font-semibold text-fg">
            Transfer
          </h3>
          {transferErrors.form ? (
            <p role="alert" className="text-sm text-danger-700">
              {transferErrors.form}
            </p>
          ) : null}
          <Select
            label="Level"
            name="transferLevel"
            value={transfer.jurisdictionLevel}
            onChange={(e) =>
              setT({ jurisdictionLevel: e.target.value as JurisdictionLevel, places: {}, departmentId: '' })
            }
          >
            {JURISDICTION_LEVELS.map((l) => (
              <option key={l} value={l}>
                {LEVEL_LABELS[l]}
              </option>
            ))}
          </Select>
          {transferLevel ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <PlacePicker
                depth={transferLevel}
                value={transfer.places}
                load={publicPlaceLoader}
                required
                name="transferPosting"
                error={transferErrors.place}
                onChange={(places: PlaceSelection) => setT({ places, departmentId: '' })}
              />
            </div>
          ) : null}
          <DepartmentSelect
            options={transferDepartments}
            waiting={transferLevel !== null && !transfer.places[transferLevel]}
            value={transfer.departmentId}
            onChange={(departmentId) => setT({ departmentId })}
            error={transferErrors.departmentId}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="New designation in English (optional)"
              name="transferDesignationEn"
              maxLength={200}
              value={transfer.designationEn}
              onChange={(e) => setT({ designationEn: e.target.value })}
            />
            <Input
              label="New designation in Gujarati (optional)"
              name="transferDesignationGu"
              lang="gu"
              maxLength={200}
              value={transfer.designationGu}
              onChange={(e) => setT({ designationGu: e.target.value })}
            />
          </div>
          <Input
            label="Effective from (optional)"
            name="effectiveFrom"
            type="date"
            value={transfer.effectiveFrom}
            onChange={(e) => setT({ effectiveFrom: e.target.value })}
            hint="Default: today."
            error={transferErrors.effectiveFrom}
          />
          <Textarea
            label="Reason"
            name="transferReason"
            rows={2}
            maxLength={1000}
            required
            value={transfer.reason}
            onChange={(e) => setT({ reason: e.target.value })}
            hint={
              row.account
                ? 'Kept in the history. The officer keeps sign-in access: their officer role moves with them.'
                : 'Kept in the history.'
            }
            error={transferErrors.reason}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setTransfer(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={transferBusy}>
              Transfer
            </Button>
          </div>
        </form>
      ) : null}

      <section
        aria-labelledby={`access-${row.id}`}
        className="flex flex-col gap-3 rounded-card border border-border p-4"
      >
        <h3 id={`access-${row.id}`} className="text-sm font-semibold text-fg">
          Sign-in access
        </h3>
        {row.account ? (
          <>
            <p className="text-sm text-fg">
              Linked to the account of {row.account.fullName ?? 'this officer'} ({row.account.phone}).{' '}
              {row.account.officerRoleActive
                ? 'They sign in to the admin site with an SMS code and see their department’s work.'
                : 'Their officer role is no longer active: remove the link and give access again.'}
            </p>
            {row.canManageAccess ? (
              <Button variant="outline" className="self-start" onClick={() => setConfirmRemove(true)}>
                Remove sign-in access
              </Button>
            ) : null}
          </>
        ) : row.status !== 'ACTIVE' ? (
          <p className="text-sm text-fg-muted">Only active officers can be given sign-in access.</p>
        ) : row.jurisdiction.level === 'NATIONAL' ? (
          <p className="text-sm text-fg-muted">
            Officers posted nationally cannot be given the officer sign-in role.
          </p>
        ) : row.canManageAccess ? (
          <form onSubmit={(e) => void giveAccess(e)} className="flex flex-wrap items-end gap-3" noValidate>
            <Input
              label="Officer's mobile number"
              name="accessPhone"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              maxLength={20}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              hint="Appoints the Department Officer role for this department and posting. An account is created only if this number has none; the officer accepts the terms at their first sign-in."
              className="min-w-56 flex-1"
            />
            <Button type="submit" loading={accessBusy} disabled={!phone.trim()}>
              Give sign-in access
            </Button>
          </form>
        ) : (
          <p className="text-sm text-fg-muted">
            No sign-in access. Ask an administrator who can appoint officials.
          </p>
        )}
        {accessError ? (
          <p role="alert" className="text-sm text-danger-700">
            {accessError}
          </p>
        ) : null}
      </section>

      <section aria-labelledby={`history-${row.id}`} className="flex flex-col gap-2">
        <h3 id={`history-${row.id}`} className="text-sm font-semibold text-fg">
          Assignment history
        </h3>
        {history === null ? (
          <LoadingState label="Loading history…" />
        ) : history.entries === null ? (
          <p className="text-sm text-danger-700">The history could not be loaded.</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {history.entries.map((entry) => (
              <li key={entry.id} className="rounded-field border border-border px-3 py-2 text-sm">
                <span className="font-medium text-fg">{describeHistory(entry)}</span>
                <span className="block text-xs text-fg-muted">
                  From {entry.effectiveFrom} · recorded {date(entry.at)} ·{' '}
                  {entry.by ? (entry.by.fullName ?? 'An administrator') : 'System'}
                </span>
                {entry.reason ? <span className="mt-1 block text-fg">Reason: {entry.reason}</span> : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <Dialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title="Remove sign-in access?"
        description="The officer's Department Officer role for this department is revoked and the account is unlinked. The profile stays."
        footer={
          <div className="flex w-full flex-col gap-3">
            <Textarea
              label="Reason"
              name="removeReason"
              rows={2}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            {accessError ? (
              <p role="alert" className="text-sm text-danger-700">
                {accessError}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirmRemove(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={accessBusy}
                disabled={reason.trim().length < 3}
                onClick={() => void removeAccess()}
              >
                Remove access
              </Button>
            </div>
          </div>
        }
      />
    </div>
  );
}

function postingLine(row: OfficerRow): string {
  if (row.jurisdiction.level === 'NATIONAL') return 'National';
  return `${LEVEL_LABELS[row.jurisdiction.level]}: ${row.jurisdiction.name ?? '—'}`;
}
