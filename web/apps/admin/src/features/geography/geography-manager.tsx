'use client';

import { callSession } from '@gp/api-client';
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
  type PlaceOption,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  PLACE_LEVEL_LABELS,
  useUnsavedChanges,
} from '@gp/ui';
import { MapPinned } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { adminCountryLoader, adminPlaceLoader } from './admin-place-loader';
import {
  type GeoFilters,
  type GeoFormErrors,
  type GeoFormValues,
  type GeoLevel,
  type GeoRow,
  LEVELS,
  PICKER,
  chainOf,
  childHref,
  describeGeoError,
  formValues,
  geoBody,
  listQuery,
  validateGeoForm,
} from './geography-logic';

type Page = { data: GeoRow[]; meta: { page: number; totalPages: number; total: number } };
type Editing = { mode: 'create' } | { mode: 'edit'; row: GeoRow };

const signInPath = (level: GeoLevel) => `/sign-in?returnTo=${encodeURIComponent(`/geography/${level}`)}`;
const date = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * One level of Geographic Management: search and filter, paginated table, details, add, edit and
 * (de)activate. Buttons appear only where the API reports `canManage`; the API still checks the
 * caller's scope on every change.
 */
export function GeographyManager({
  level,
  initialFilters,
  canAdd,
}: {
  level: GeoLevel;
  initialFilters: GeoFilters;
  canAdd: boolean;
}) {
  const router = useRouter();
  const info = LEVELS[level];

  // ----- list -----
  const [filters, setFilters] = useState<GeoFilters>(initialFilters);
  const [searchText, setSearchText] = useState(initialFilters.search);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const requestKey = `${listQuery(filters, page)}#${reload}`;
  const [result, setResult] = useState<{ key: string; page: Page | null; error: string | null } | null>(null);
  const loading = result?.key !== requestKey;

  useEffect(() => {
    let alive = true;
    void callSession<GeoRow[]>(`/session/geography/${level}?${listQuery(filters, page)}`, {
      method: 'GET',
    }).then((res) => {
      if (!alive) return;
      if (res.ok) {
        const meta = res.meta ?? { page, totalPages: page, total: res.data.length };
        setResult({ key: requestKey, page: { data: res.data, meta }, error: null });
      } else {
        if (['SESSION_INVALID', 'UNAUTHENTICATED'].includes(res.error.code))
          router.replace(signInPath(level));
        setResult({ key: requestKey, page: null, error: res.error.message });
      }
    });
    return () => {
      alive = false;
    };
    // requestKey covers level, filters, page and reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, level]);

  function applySearch(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilters((f) => ({ ...f, search: searchText }));
  }

  // ----- notices -----
  const [notice, setNotice] = useState<string | null>(null);

  // ----- details -----
  const [viewing, setViewing] = useState<GeoRow | null>(null);

  // ----- add / edit -----
  const [editing, setEditing] = useState<Editing | null>(null);
  const [values, setValues] = useState<GeoFormValues>(() => formValues(null));
  const [errors, setErrors] = useState<GeoFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState<string>('');
  const dirty = editing !== null && JSON.stringify(values) !== baseline;
  useUnsavedChanges(dirty && !saving);

  function open(next: Editing) {
    const initial =
      next.mode === 'edit'
        ? formValues(next.row, chainOf(level, next.row))
        : formValues(null, filters.places, filters.countryId);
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

  const set = (patch: Partial<GeoFormValues>) => setValues((v) => ({ ...v, ...patch }));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const creating = editing.mode === 'create';
    const found = validateGeoForm(level, values, creating);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    const res = await callSession<GeoRow>(
      creating ? `/session/geography/${level}` : `/session/geography/${level}/${editing.row.id}`,
      { method: creating ? 'POST' : 'PATCH', body: geoBody(level, values, creating) },
    );
    setSaving(false);
    if (res.ok) {
      setEditing(null);
      setNotice(`${capital(info.singular)} “${res.data.displayName ?? ''}” ${creating ? 'added' : 'saved'}.`);
      setReload((n) => n + 1);
      return;
    }
    const view = describeGeoError(res.error.code, info.singular);
    setErrors(view.errors);
    if (view.signIn) router.replace(signInPath(level));
  }

  // ----- (de)activate -----
  const [toggling, setToggling] = useState<GeoRow | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);

  async function toggle() {
    if (!toggling) return;
    setToggleBusy(true);
    const res = await callSession<GeoRow>(`/session/geography/${level}/${toggling.id}`, {
      method: 'PATCH',
      body: { isActive: !toggling.isActive },
    });
    setToggleBusy(false);
    if (!res.ok) {
      setToggleError(describeGeoError(res.error.code, info.singular).errors.form ?? 'The change failed.');
      return;
    }
    setNotice(
      `${capital(info.singular)} “${res.data.displayName ?? ''}” ${res.data.isActive ? 'activated' : 'deactivated'}.`,
    );
    setToggling(null);
    setReload((n) => n + 1);
  }

  const rows = result?.page?.data ?? [];
  const meta = result?.page?.meta;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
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
              label="Status"
              name="status"
              value={filters.status}
              onChange={(e) => {
                setPage(1);
                setFilters((f) => ({ ...f, status: e.target.value as GeoFilters['status'] }));
              }}
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
            <Button type="submit">Search</Button>
          </form>
          {info.country ? (
            <div className="max-w-xs">
              <CountrySelect
                label="Country"
                allowAny
                value={filters.countryId}
                onChange={(countryId) => {
                  setPage(1);
                  setFilters((f) => ({ ...f, countryId }));
                }}
              />
            </div>
          ) : null}
          {info.parent ? (
            <details open={Object.keys(filters.places).length > 0}>
              <summary className="cursor-pointer text-sm font-medium text-fg">Filter by place</summary>
              <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <PlacePicker
                  depth={info.filter ?? info.parent}
                  value={filters.places}
                  load={adminPlaceLoader}
                  allowAny
                  name="filter"
                  onChange={(places) => {
                    setPage(1);
                    setFilters((f) => ({ ...f, places }));
                  }}
                />
              </div>
            </details>
          ) : null}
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
            Add {info.singular}
          </Button>
        ) : null}
      </div>

      {loading && !result ? (
        <LoadingState label={`Loading ${info.title.toLowerCase()}…`} />
      ) : result?.error ? (
        <ErrorState
          title={`${info.title} could not be loaded`}
          description="Please try again."
          action={<Button onClick={() => setReload((n) => n + 1)}>Try again</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<MapPinned />}
          title={`No ${info.title.toLowerCase()} found`}
          description={
            filters.search ||
            Object.keys(filters.places).length > 0 ||
            filters.countryId ||
            filters.status !== 'all'
              ? 'Change the search or filters.'
              : `Add the first ${info.singular}.`
          }
        />
      ) : (
        <div className="flex flex-col gap-3" aria-busy={loading || undefined}>
          <Table label={info.title}>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                {info.code !== 'none' ? <TableHead>Code</TableHead> : null}
                {info.slug ? <TableHead>URL name</TableHead> : null}
                {info.parent || info.country ? <TableHead>Belongs to</TableHead> : null}
                {info.child ? <TableHead>{LEVELS[info.child].title}</TableHead> : null}
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const children = info.child ? childHref(level, row) : null;
                const childCount = info.child ? Object.values(row.counts ?? {})[0] : undefined;
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <span className="font-medium text-fg">{row.name.en ?? row.name.gu}</span>
                      {row.name.en && row.name.gu ? (
                        <span className="block text-xs text-fg-muted" lang="gu">
                          {row.name.gu}
                        </span>
                      ) : null}
                    </TableCell>
                    {info.code !== 'none' ? (
                      <TableCell className="font-mono text-xs">{row.code ?? '—'}</TableCell>
                    ) : null}
                    {info.slug ? <TableCell className="font-mono text-xs">{row.slug}</TableCell> : null}
                    {info.parent || info.country ? (
                      <TableCell className="text-sm text-fg-muted">{parentLine(row)}</TableCell>
                    ) : null}
                    {info.child ? (
                      <TableCell>
                        {children ? (
                          <Link
                            href={children}
                            className="text-sm text-primary-700 underline-offset-2 hover:underline"
                          >
                            {childCount ?? 0} · view
                          </Link>
                        ) : null}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <Badge tone={row.isActive ? 'success' : 'neutral'}>
                        {row.isActive ? 'Active' : 'Inactive'}
                      </Badge>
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
                );
              })}
            </TableBody>
          </Table>
          {meta ? (
            <Pagination
              page={meta.page}
              totalPages={meta.totalPages}
              total={meta.total}
              noun={info.title.toLowerCase()}
              disabled={loading}
              onPage={setPage}
            />
          ) : null}
        </div>
      )}

      {/* Details */}
      <Dialog
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title={viewing ? (viewing.displayName ?? capital(info.singular)) : ''}
        description={viewing ? `${capital(info.singular)} details` : undefined}
        size="lg"
      >
        {viewing ? <Details level={level} row={viewing} /> : null}
      </Dialog>

      {/* Add / edit */}
      <Dialog
        open={editing !== null}
        onClose={close}
        title={editing?.mode === 'edit' ? `Edit ${info.singular}` : `Add ${info.singular}`}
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
          {editing?.mode === 'create' && info.country ? (
            <CountrySelect
              label="Country"
              required
              value={values.countryId}
              error={errors.parent}
              onChange={(countryId) => set({ countryId })}
            />
          ) : editing?.mode === 'edit' && info.country ? (
            <p className="text-sm text-fg-muted">
              Belongs to {parentLine(editing.row)}. This cannot be changed: records already use this place.
            </p>
          ) : null}
          {editing?.mode === 'create' && info.parent ? (
            <fieldset className="flex flex-col gap-4 rounded-card border border-border p-4">
              <legend className="px-1 text-sm font-medium text-fg">Belongs to</legend>
              <PlacePicker
                depth={info.parent}
                value={values.parent}
                load={adminPlaceLoader}
                required
                name="parent"
                error={errors.parent}
                emptyHint={(lvl) =>
                  `No ${PLACE_LEVEL_LABELS[lvl].toLowerCase()} here yet. Add one in the ${LEVELS[PICKER[lvl].level].title} tab first.`
                }
                onChange={(parent) =>
                  set({
                    parent,
                    // A Panchayat of another taluka cannot stay chosen.
                    gramPanchayatId: parent.TALUKA === values.parent.TALUKA ? values.gramPanchayatId : '',
                  })
                }
              />
              {info.panchayat ? (
                <PanchayatSelect
                  talukaId={values.parent.TALUKA}
                  value={values.gramPanchayatId}
                  onChange={(gramPanchayatId) => set({ gramPanchayatId })}
                />
              ) : null}
            </fieldset>
          ) : editing?.mode === 'edit' && info.parent ? (
            <>
              <p className="text-sm text-fg-muted">
                Belongs to {parentLine(editing.row)}. This cannot be changed: records already use this place.
              </p>
              {info.panchayat && !editing.row.gramPanchayat && editing.row.taluka ? (
                <PanchayatSelect
                  talukaId={editing.row.taluka.id}
                  value={values.gramPanchayatId}
                  onChange={(gramPanchayatId) => set({ gramPanchayatId })}
                />
              ) : null}
            </>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Name in English"
              name="nameEn"
              maxLength={150}
              value={values.nameEn}
              onChange={(e) => set({ nameEn: e.target.value })}
              error={errors.name}
            />
            <Input
              label="Name in Gujarati"
              name="nameGu"
              lang="gu"
              maxLength={150}
              value={values.nameGu}
              onChange={(e) => set({ nameGu: e.target.value })}
              hint="At least one of the two names is required."
            />
          </div>
          {info.code !== 'none' ? (
            <Input
              label={info.code === 'optional' ? 'Code (optional)' : 'Code'}
              name="code"
              required={info.code !== 'optional'}
              maxLength={info.code === 'iso' ? 2 : info.code === 'required' ? 8 : 16}
              value={values.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              hint={
                info.code === 'iso'
                  ? 'Two-letter ISO country code, e.g. IN.'
                  : info.code === 'required'
                    ? 'Short code used in ticket numbers, e.g. GJ.'
                    : `Unique within its ${PLACE_LEVEL_LABELS[info.parent ?? 'STATE'].toLowerCase()}.`
              }
              error={errors.code}
            />
          ) : null}
          {info.slug ? (
            <Input
              label="URL name"
              name="slug"
              required
              maxLength={180}
              value={values.slug}
              onChange={(e) => set({ slug: e.target.value.toLowerCase() })}
              hint="Lower-case words joined by dashes; used in the Panchayat's web address."
              error={errors.slug}
            />
          ) : null}
          {info.pincode ? (
            <Input
              label="PIN code (optional)"
              name="pincode"
              inputMode="numeric"
              maxLength={6}
              value={values.pincode}
              onChange={(e) => set({ pincode: e.target.value })}
              error={errors.pincode}
            />
          ) : null}
          {info.lgdCode && editing?.mode === 'create' ? (
            <Input
              label="LGD code (optional)"
              name="lgdCode"
              inputMode="numeric"
              maxLength={8}
              value={values.lgdCode}
              onChange={(e) => set({ lgdCode: e.target.value })}
              hint="Local Government Directory code, if known."
              error={errors.lgdCode}
            />
          ) : null}
          {info.group ? (
            <label className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={values.isGroupPanchayat}
                onChange={(e) => set({ isGroupPanchayat: e.target.checked })}
              />
              Group (“Juth”) Panchayat covering more than one village
            </label>
          ) : null}
          {info.description ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Textarea
                label="Description in English (optional)"
                name="descriptionEn"
                rows={3}
                maxLength={1000}
                value={values.descriptionEn}
                onChange={(e) => set({ descriptionEn: e.target.value })}
              />
              <Textarea
                label="Description in Gujarati (optional)"
                name="descriptionGu"
                lang="gu"
                rows={3}
                maxLength={1000}
                value={values.descriptionGu}
                onChange={(e) => set({ descriptionGu: e.target.value })}
              />
            </div>
          ) : null}
          {editing?.mode === 'create' && (level === 'states' || level === 'panchayats') ? (
            <p className="text-sm text-fg-muted">
              It starts inactive: activate it when it is ready to appear on the websites and in the app.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editing?.mode === 'edit' ? 'Save' : `Add ${info.singular}`}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Confirm (de)activation */}
      <Dialog
        open={toggling !== null}
        onClose={() => setToggling(null)}
        title={toggling?.isActive ? `Deactivate ${info.singular}?` : `Activate ${info.singular}?`}
        description={
          toggling
            ? toggling.isActive
              ? `“${toggling.displayName ?? ''}” will no longer be offered in forms and pickers, and everything below it is hidden from the public. Records that already use it keep it. You can activate it again later.`
              : `“${toggling.displayName ?? ''}” will be offered in forms and pickers again (if the places above it are active).`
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

function Details({ level, row }: { level: GeoLevel; row: GeoRow }) {
  const info = LEVELS[level];
  const children = childHref(level, row);
  const items: [string, string | null | undefined][] = [
    ['Name in English', row.name.en],
    ['Name in Gujarati', row.name.gu],
    ['Code', info.code !== 'none' ? (row.code ?? '—') : undefined],
    ['URL name', row.slug],
    ['PIN code', info.pincode ? (row.pincode ?? '—') : undefined],
    ['LGD code', info.lgdCode ? (row.lgdCode ? String(row.lgdCode) : '—') : undefined],
    ['Group Panchayat', info.group ? (row.isGroupPanchayat ? 'Yes' : 'No') : undefined],
    ['Belongs to', info.parent || info.country ? parentLine(row) : undefined],
    ['Gram Panchayat', info.panchayat ? (row.gramPanchayat?.name ?? 'Not linked yet') : undefined],
    ['Description (English)', info.description ? (row.description?.en ?? '—') : undefined],
    ['Description (Gujarati)', info.description ? (row.description?.gu ?? '—') : undefined],
    ['Status', row.isActive ? 'Active' : 'Inactive'],
    [
      'Created by',
      row.createdBy
        ? (row.createdBy.fullName ?? 'An administrator')
        : 'Imported (before Geographic Management)',
    ],
    ['Created', date(row.createdAt)],
    ['Last changed', date(row.updatedAt)],
    ...Object.entries(row.counts ?? {}).map(([k, v]) => [`Number of ${k}`, String(v)] as [string, string]),
  ];
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {items
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs font-medium text-fg-muted">{k}</dt>
              <dd className="mt-0.5 break-words text-sm text-fg">{v ?? '—'}</dd>
            </div>
          ))}
      </dl>
      {children && info.child ? (
        <Link href={children} className="self-start text-sm font-medium text-primary-700 hover:underline">
          View its {LEVELS[info.child].title.toLowerCase()}
        </Link>
      ) : null}
    </div>
  );
}

/**
 * The country of a state: chosen when the state is added (the only country is chosen at once), or
 * a filter of the states list ("Any country").
 */
function CountrySelect({
  label,
  value,
  onChange,
  required,
  allowAny,
  error,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  required?: boolean;
  allowAny?: boolean;
  error?: string;
}) {
  const [options, setOptions] = useState<PlaceOption[] | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    adminCountryLoader().then(
      (list) => {
        if (!live) return;
        setOptions(list);
        const only = list.length === 1 ? list[0] : undefined;
        if (only && !allowAny && !value) onChange(only.id);
      },
      () => {
        if (live) setOptions('error');
      },
    );
    return () => {
      live = false;
    };
    // Loaded once per attempt; the current value only matters for the first choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  const list = Array.isArray(options) ? options : [];
  return (
    <div className="flex flex-col gap-1.5">
      <Select
        label={label}
        name={allowAny ? 'filter-country' : 'countryId'}
        required={required}
        disabled={options === null || options === 'error'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        error={error}
        aria-busy={options === null || undefined}
        hint={options === null ? 'Loading the countries…' : undefined}
      >
        <option value="">{allowAny ? 'Any country' : 'Choose a country'}</option>
        {list.map((o) => (
          <option key={o.id} value={o.id}>
            {o.inactive ? `${o.name} (inactive)` : o.name}
          </option>
        ))}
      </Select>
      {options === 'error' ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-700">
          The country list could not be loaded.
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * A village's Gram Panchayat: optional, one of its taluka (inactive ones included, marked). Once
 * saved it cannot be changed, because the village's residents and records then belong to it.
 */
function PanchayatSelect({
  talukaId,
  value,
  onChange,
}: {
  talukaId: string | undefined;
  value: string;
  onChange: (id: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ talukaId: string; options: PlaceOption[] | 'error' } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!talukaId) return;
    let live = true;
    adminPlaceLoader('PANCHAYAT', talukaId).then(
      (options) => {
        if (live) setLoaded({ talukaId, options });
      },
      () => {
        if (live) setLoaded({ talukaId, options: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [talukaId, attempt]);
  const list = talukaId && loaded?.talukaId === talukaId ? loaded.options : undefined;
  const options = Array.isArray(list) ? list : [];
  const loading = Boolean(talukaId) && list === undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Select
        label="Gram Panchayat (optional)"
        name="gramPanchayatId"
        disabled={!talukaId || loading || list === 'error' || options.length === 0}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-busy={loading || undefined}
        hint={
          !talukaId
            ? 'Choose the taluka first.'
            : loading
              ? 'Loading the Gram Panchayats…'
              : options.length === 0 && list !== 'error'
                ? 'No Gram Panchayat in this taluka yet. You can link one later.'
                : 'Residents can choose this village once it is linked to its Gram Panchayat. Once saved, it cannot be changed.'
        }
      >
        <option value="">No Gram Panchayat yet</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.inactive ? `${o.name} (inactive)` : o.name}
          </option>
        ))}
      </Select>
      {list === 'error' ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-700">
          The Gram Panchayat list could not be loaded.
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </p>
      ) : null}
    </div>
  );
}

function parentLine(row: GeoRow): string {
  return [row.gramPanchayat, row.taluka, row.district, row.state, row.country]
    .filter((p): p is { id: string; name: string | null } => p != null)
    .map((p) => p.name ?? '—')
    .join(', ');
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
