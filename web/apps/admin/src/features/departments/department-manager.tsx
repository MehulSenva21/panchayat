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
import { Landmark } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import {
  DEPARTMENT_LEVELS,
  type DepartmentFilters,
  type DepartmentFormErrors,
  type DepartmentFormValues,
  type DepartmentLevel,
  type DepartmentRow,
  type HistoryEntry,
  LEVEL_LABELS,
  areaLevel,
  departmentBody,
  describeDepartmentError,
  describeHistory,
  formValues,
  isMove,
  listQuery,
  validateDepartmentForm,
} from './departments-logic';

type Page = { data: DepartmentRow[]; meta: { page: number; totalPages: number; total: number } };
type Editing = { mode: 'create' } | { mode: 'edit'; row: DepartmentRow };

const SIGN_IN = `/sign-in?returnTo=${encodeURIComponent('/departments')}`;
const SIGNED_OUT = ['SESSION_INVALID', 'UNAUTHENTICATED'];
const date = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const logoUrl = (row: DepartmentRow) =>
  `/session/departments/${row.id}/logo?v=${encodeURIComponent(row.updatedAt)}`;

/**
 * Department Management: search and filter, paginated table, details with logo and history, add,
 * edit, move (with a reason) and (de)activate. Buttons appear only where the API reports
 * `canManage`; the API checks the caller's scope on every change.
 */
export function DepartmentManager({ canAdd }: { canAdd: boolean }) {
  const router = useRouter();

  // ----- list -----
  const [filters, setFilters] = useState<DepartmentFilters>({ search: '', status: 'all', level: 'all' });
  const [searchText, setSearchText] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const requestKey = `${listQuery(filters, page)}#${reload}`;
  const [result, setResult] = useState<{ key: string; page: Page | null; error: string | null } | null>(null);
  const loading = result?.key !== requestKey;

  useEffect(() => {
    let alive = true;
    void callSession<DepartmentRow[]>(`/session/departments?${listQuery(filters, page)}`, {
      method: 'GET',
    }).then((res) => {
      if (!alive) return;
      if (res.ok) {
        const meta = res.meta ?? { page, totalPages: page, total: res.data.length };
        setResult({ key: requestKey, page: { data: res.data, meta }, error: null });
      } else {
        if (SIGNED_OUT.includes(res.error.code)) router.replace(SIGN_IN);
        setResult({ key: requestKey, page: null, error: res.error.message });
      }
    });
    return () => {
      alive = false;
    };
    // requestKey covers filters, page and reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  function applySearch(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilters((f) => ({ ...f, search: searchText }));
  }

  const [notice, setNotice] = useState<string | null>(null);

  // ----- details (with logo and history) -----
  const [viewing, setViewing] = useState<DepartmentRow | null>(null);

  // ----- add / edit -----
  const [editing, setEditing] = useState<Editing | null>(null);
  const [values, setValues] = useState<DepartmentFormValues>(() => formValues(null));
  const [errors, setErrors] = useState<DepartmentFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState('');
  const dirty = editing !== null && JSON.stringify(values) !== baseline;
  useUnsavedChanges(dirty && !saving);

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

  const set = (patch: Partial<DepartmentFormValues>) => setValues((v) => ({ ...v, ...patch }));
  const editingRow = editing?.mode === 'edit' ? editing.row : null;
  const moving = editingRow ? isMove(editingRow, values) : false;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const found = validateDepartmentForm(values, editingRow);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    const res = await callSession<DepartmentRow>(
      editingRow ? `/session/departments/${editingRow.id}` : '/session/departments',
      { method: editingRow ? 'PATCH' : 'POST', body: departmentBody(values, editingRow) },
    );
    setSaving(false);
    if (res.ok) {
      setEditing(null);
      setNotice(`Department “${res.data.displayName ?? res.data.code}” ${editingRow ? 'saved' : 'added'}.`);
      setReload((n) => n + 1);
      return;
    }
    const view = describeDepartmentError(res.error.code);
    setErrors(view.errors);
    if (view.signIn) router.replace(SIGN_IN);
  }

  // ----- (de)activate -----
  const [toggling, setToggling] = useState<DepartmentRow | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);

  async function toggle() {
    if (!toggling) return;
    setToggleBusy(true);
    const res = await callSession<DepartmentRow>(`/session/departments/${toggling.id}`, {
      method: 'PATCH',
      body: { isActive: !toggling.isActive },
    });
    setToggleBusy(false);
    if (!res.ok) {
      setToggleError(describeDepartmentError(res.error.code).errors.form ?? 'The change failed.');
      return;
    }
    setNotice(
      `Department “${res.data.displayName ?? ''}” ${res.data.isActive ? 'activated' : 'deactivated'}.`,
    );
    setToggling(null);
    setReload((n) => n + 1);
  }

  const rows = result?.page?.data ?? [];
  const meta = result?.page?.meta;
  const pickerLevel = areaLevel(values.level);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={applySearch} className="flex flex-wrap items-end gap-3" role="search">
            <Input
              label="Search"
              name="search"
              value={searchText}
              maxLength={100}
              onChange={(e) => setSearchText(e.target.value)}
              hint="Name in English or Gujarati, or code"
              className="min-w-56 flex-1"
            />
            <Select
              label="Level"
              name="level"
              value={filters.level}
              onChange={(e) => {
                setPage(1);
                setFilters((f) => ({ ...f, level: e.target.value as DepartmentFilters['level'] }));
              }}
            >
              <option value="all">All levels</option>
              {DEPARTMENT_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {LEVEL_LABELS[l]}
                </option>
              ))}
            </Select>
            <Select
              label="Status"
              name="status"
              value={filters.status}
              onChange={(e) => {
                setPage(1);
                setFilters((f) => ({ ...f, status: e.target.value as DepartmentFilters['status'] }));
              }}
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
            <Button type="submit">Search</Button>
          </form>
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
          <Button onClick={() => open({ mode: 'create' })} className="ml-auto">
            Add department
          </Button>
        ) : null}
      </div>

      {loading && !result ? (
        <LoadingState label="Loading departments…" />
      ) : result?.error ? (
        <ErrorState
          title="Departments could not be loaded"
          description="Please try again."
          action={<Button onClick={() => setReload((n) => n + 1)}>Try again</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Landmark />}
          title="No departments found"
          description={
            filters.search || filters.level !== 'all' || filters.status !== 'all'
              ? 'Change the search or filters.'
              : 'Add the first department.'
          }
        />
      ) : (
        <div className="flex flex-col gap-3" aria-busy={loading || undefined}>
          <Table label="Departments">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Works in</TableHead>
                <TableHead>Officers</TableHead>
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
                      {row.hasLogo ? (
                        // eslint-disable-next-line @next/next/no-img-element -- private, session-checked image
                        <img src={logoUrl(row)} alt="" className="size-8 rounded object-contain" />
                      ) : (
                        <Landmark aria-hidden className="size-8 p-1 text-fg-muted" />
                      )}
                      <span>
                        <span className="font-medium text-fg">{row.name.en ?? row.name.gu}</span>
                        {row.name.en && row.name.gu ? (
                          <span className="block text-xs text-fg-muted" lang="gu">
                            {row.name.gu}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{row.code}</TableCell>
                  <TableCell className="text-sm text-fg-muted">{areaLine(row)}</TableCell>
                  <TableCell className="tabular-nums">{row.counts.officers}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={row.isActive ? 'success' : 'neutral'}>
                        {row.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                      {row.reviewStatus !== 'CONFIRMED' ? (
                        <Badge tone="warning">
                          {row.reviewStatus === 'MERGED' ? 'Merged' : 'Needs review'}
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
                        <>
                          <Button variant="ghost" size="sm" onClick={() => open({ mode: 'edit', row })}>
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setToggleError(null);
                              setToggling(row);
                            }}
                          >
                            {row.isActive ? 'Deactivate' : 'Activate'}
                          </Button>
                        </>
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
              noun="departments"
              disabled={loading}
              onPage={setPage}
            />
          ) : null}
        </div>
      )}

      {/* Details, logo and history */}
      <Dialog
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title={viewing ? (viewing.displayName ?? viewing.code) : ''}
        description="Department details"
        size="lg"
      >
        {viewing ? (
          <Details
            key={viewing.id}
            row={viewing}
            onChanged={(next) => {
              setViewing(next);
              setReload((n) => n + 1);
            }}
            onSignedOut={() => router.replace(SIGN_IN)}
          />
        ) : null}
      </Dialog>

      {/* Add / edit */}
      <Dialog
        open={editing !== null}
        onClose={close}
        title={editingRow ? 'Edit department' : 'Add department'}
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
              Code <span className="font-mono">{editingRow.code}</span> (cannot be changed).
            </p>
          ) : (
            <Input
              label="Code"
              name="code"
              required
              maxLength={64}
              value={values.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              hint='Unique; capital letters, digits, "_" or "-", e.g. WATER-SUPPLY.'
              error={errors.code}
            />
          )}
          <fieldset className="flex flex-col gap-4 rounded-card border border-border p-4">
            <legend className="px-1 text-sm font-medium text-fg">Works in</legend>
            <Select
              label="Level"
              name="departmentLevel"
              value={values.level}
              onChange={(e) => set({ level: e.target.value as DepartmentLevel })}
            >
              {DEPARTMENT_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {LEVEL_LABELS[l]}
                </option>
              ))}
            </Select>
            {pickerLevel ? (
              <div className="grid gap-4 sm:grid-cols-3">
                <PlacePicker
                  depth={pickerLevel}
                  value={values.area}
                  load={publicPlaceLoader}
                  required
                  name="area"
                  error={errors.area}
                  onChange={(area) => set({ area })}
                />
              </div>
            ) : errors.area ? (
              <p className="text-sm text-danger-700">{errors.area}</p>
            ) : null}
            {moving ? (
              <Textarea
                label="Reason for the change"
                name="reason"
                rows={2}
                maxLength={1000}
                required
                value={values.reason}
                onChange={(e) => set({ reason: e.target.value })}
                hint="Moving a department to another level or area is kept in its history with this reason."
                error={errors.reason}
              />
            ) : null}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              label="Phone (optional)"
              name="phone"
              type="tel"
              maxLength={20}
              value={values.phone}
              onChange={(e) => set({ phone: e.target.value })}
              error={errors.phone}
            />
            <Input
              label="Email (optional)"
              name="email"
              type="email"
              maxLength={254}
              value={values.email}
              onChange={(e) => set({ email: e.target.value })}
              error={errors.email}
            />
            <Input
              label="Website (optional)"
              name="website"
              type="url"
              maxLength={500}
              value={values.website}
              onChange={(e) => set({ website: e.target.value })}
              error={errors.website}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Textarea
              label="Description in English (optional)"
              name="descriptionEn"
              rows={3}
              maxLength={2000}
              value={values.descriptionEn}
              onChange={(e) => set({ descriptionEn: e.target.value })}
            />
            <Textarea
              label="Description in Gujarati (optional)"
              name="descriptionGu"
              lang="gu"
              rows={3}
              maxLength={2000}
              value={values.descriptionGu}
              onChange={(e) => set({ descriptionGu: e.target.value })}
            />
          </div>
          {!editingRow ? (
            <p className="text-sm text-fg-muted">
              Add the logo from the department&apos;s details once it is saved.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editingRow ? 'Save' : 'Add department'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Confirm (de)activation */}
      <Dialog
        open={toggling !== null}
        onClose={() => setToggling(null)}
        title={toggling?.isActive ? 'Deactivate department?' : 'Activate department?'}
        description={
          toggling
            ? toggling.isActive
              ? `“${toggling.displayName ?? ''}” will no longer be offered when appointing officers. Officers and records that already use it keep it. You can activate it again later.`
              : `“${toggling.displayName ?? ''}” will be offered when appointing officers again.`
            : undefined
        }
        footer={
          <div className="flex flex-col items-end gap-2">
            {toggleError ? (
              <p role="alert" className="text-sm text-danger-700">
                {toggleError}
              </p>
            ) : null}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setToggling(null)}>
                Cancel
              </Button>
              <Button
                variant={toggling?.isActive ? 'danger' : 'primary'}
                loading={toggleBusy}
                onClick={() => void toggle()}
              >
                {toggling?.isActive ? 'Deactivate' : 'Activate'}
              </Button>
            </div>
          </div>
        }
      />
    </div>
  );
}

function Details({
  row,
  onChanged,
  onSignedOut,
}: {
  row: DepartmentRow;
  onChanged: (row: DepartmentRow) => void;
  onSignedOut: () => void;
}) {
  const [history, setHistory] = useState<{ entries: HistoryEntry[] | null; error: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    void callSession<HistoryEntry[]>(`/session/departments/${row.id}/history`, { method: 'GET' }).then(
      (res) => {
        if (alive) setHistory(res.ok ? { entries: res.data, error: false } : { entries: null, error: true });
      },
    );
    return () => {
      alive = false;
    };
  }, [row.id]);

  const items: [string, string | null][] = [
    ['Name in English', row.name.en ?? null],
    ['Name in Gujarati', row.name.gu ?? null],
    ['Code', row.code],
    ['Works in', areaLine(row)],
    ['Phone', row.phone],
    ['Email', row.email],
    ['Website', row.website],
    ['Description (English)', row.description?.en ?? null],
    ['Description (Gujarati)', row.description?.gu ?? null],
    ['Status', row.isActive ? 'Active' : 'Inactive'],
    [
      'Review',
      row.reviewStatus === 'CONFIRMED'
        ? 'Confirmed'
        : row.reviewStatus === 'MERGED'
          ? `Merged into ${row.mergedInto?.name ?? row.mergedInto?.code ?? '—'}`
          : 'Imported; needs review',
    ],
    ['Original name (imported)', row.legacyName],
    ['Officers appointed', String(row.counts.officers)],
    [
      'Created by',
      row.createdBy
        ? (row.createdBy.fullName ?? 'An administrator')
        : 'Imported (before Department Management)',
    ],
    ['Created', date(row.createdAt)],
    ['Last changed', date(row.updatedAt)],
  ];

  return (
    <div className="flex flex-col gap-6">
      {row.canManage ? (
        <section aria-label="Logo">
          <ProfilePhotoEditor<DepartmentRow>
            endpoint={`/session/departments/${row.id}/logo`}
            version={row.hasLogo ? row.updatedAt : null}
            name={row.displayName}
            accept={PROFILE_PHOTO.types}
            maxBytes={PROFILE_PHOTO.maxBytes}
            onChanged={onChanged}
            onSignedOut={onSignedOut}
            record={{
              field: 'image',
              noun: 'logo',
              note: 'Logo or icon: JPEG, PNG or WebP, up to 5 MB. Stored as a new image without its metadata.',
              alt: `Logo of ${row.displayName ?? row.code}`,
            }}
          />
        </section>
      ) : row.hasLogo ? (
        // eslint-disable-next-line @next/next/no-img-element -- private, session-checked image
        <img
          src={logoUrl(row)}
          alt={`Logo of ${row.displayName ?? row.code}`}
          className="size-28 object-contain"
        />
      ) : null}
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {items
          .filter(([k, v]) => v !== null || !k.startsWith('Original'))
          .map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs font-medium text-fg-muted">{k}</dt>
              <dd className="mt-0.5 break-words text-sm text-fg">{v ?? '—'}</dd>
            </div>
          ))}
      </dl>
      <section aria-labelledby={`history-${row.id}`} className="flex flex-col gap-2">
        <h3 id={`history-${row.id}`} className="text-sm font-semibold text-fg">
          History
        </h3>
        {history === null ? (
          <LoadingState label="Loading history…" />
        ) : history.error ? (
          <p className="text-sm text-danger-700">The history could not be loaded.</p>
        ) : history.entries?.length === 0 ? (
          <p className="text-sm text-fg-muted">No recorded changes.</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {history.entries?.map((entry, i) => (
              <li key={i} className="rounded-field border border-border px-3 py-2 text-sm">
                <span className="font-medium text-fg">{describeHistory(entry)}</span>
                <span className="block text-xs text-fg-muted">
                  {date(entry.at)} · {entry.by ? (entry.by.fullName ?? 'An administrator') : 'System'}
                </span>
                {entry.reason ? <span className="mt-1 block text-fg">Reason: {entry.reason}</span> : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function areaLine(row: DepartmentRow): string {
  if (row.level === 'NATIONAL') return 'National';
  return `${LEVEL_LABELS[row.level]}: ${row.area?.name ?? '—'}`;
}
