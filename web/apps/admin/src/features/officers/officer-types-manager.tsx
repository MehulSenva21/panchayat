'use client';

import { callSession } from '@gp/api-client';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  useUnsavedChanges,
} from '@gp/ui';
import { Shapes } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import {
  type OfficerTypeRow,
  type TypeFormValues,
  describeOfficerError,
  typeBody,
  typeValues,
  validateType,
} from './officers-logic';

const SIGN_IN = `/sign-in?returnTo=${encodeURIComponent('/officers/types')}`;

/**
 * Officer types (e.g. Talati-cum-Mantri, Engineer): a national list. Everyone with access to
 * officers sees it; only administrators with a national scope change it (`canManage`).
 */
export function OfficerTypesManager() {
  const router = useRouter();
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ key: number; rows: OfficerTypeRow[] | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void callSession<OfficerTypeRow[]>('/session/officer-types?status=all', { method: 'GET' }).then((res) => {
      if (!alive) return;
      if (!res.ok && ['SESSION_INVALID', 'UNAUTHENTICATED'].includes(res.error.code)) router.replace(SIGN_IN);
      setResult({ key: reload, rows: res.ok ? res.data : null });
    });
    return () => {
      alive = false;
    };
  }, [reload, router]);

  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ row: OfficerTypeRow | null } | null>(null);
  const [values, setValues] = useState<TypeFormValues>(() => typeValues(null));
  const [errors, setErrors] = useState<Partial<Record<'code' | 'name' | 'form', string>>>({});
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState('');
  const dirty = editing !== null && JSON.stringify(values) !== baseline;
  useUnsavedChanges(dirty && !saving);
  const set = (patch: Partial<TypeFormValues>) => setValues((v) => ({ ...v, ...patch }));

  function open(row: OfficerTypeRow | null) {
    const initial = typeValues(row);
    setEditing({ row });
    setValues(initial);
    setBaseline(JSON.stringify(initial));
    setErrors({});
    setNotice(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const isEdit = editing.row !== null;
    const found = validateType(values, isEdit);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    const res = await callSession<OfficerTypeRow>(
      isEdit ? `/session/officer-types/${editing.row?.id ?? ''}` : '/session/officer-types',
      { method: isEdit ? 'PATCH' : 'POST', body: typeBody(values, isEdit) },
    );
    setSaving(false);
    if (res.ok) {
      setEditing(null);
      setNotice(`Officer type “${res.data.displayName ?? res.data.code}” ${isEdit ? 'saved' : 'added'}.`);
      setReload((n) => n + 1);
      return;
    }
    const view = describeOfficerError(
      res.error.code,
      res.error.code === 'CONFLICT' ? 'This code or name is already used.' : res.error.message,
    );
    setErrors({ form: view.errors.form ?? view.errors.place });
    if (view.signIn) router.replace(SIGN_IN);
  }

  async function toggle(row: OfficerTypeRow) {
    const res = await callSession<OfficerTypeRow>(`/session/officer-types/${row.id}`, {
      method: 'PATCH',
      body: { isActive: !row.isActive },
    });
    setNotice(
      res.ok
        ? `Officer type “${res.data.displayName ?? res.data.code}” ${res.data.isActive ? 'activated' : 'deactivated'}.`
        : (describeOfficerError(res.error.code).errors.form ?? 'The change failed.'),
    );
    if (res.ok) setReload((n) => n + 1);
  }

  const rows = result?.rows;
  const canManage = (rows ?? []).some((r) => r.canManage) || (rows?.length === 0 && result !== null);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="status" aria-live="polite" className="empty:hidden">
          {notice ? (
            <p className="rounded-field border border-border bg-surface-muted px-3 py-2 text-sm text-fg">
              {notice}
            </p>
          ) : null}
        </div>
        {canManage ? (
          <Button className="ml-auto" onClick={() => open(null)}>
            Add officer type
          </Button>
        ) : null}
      </div>
      {result === null ? (
        <LoadingState label="Loading officer types…" />
      ) : rows === null ? (
        <ErrorState
          title="Officer types could not be loaded"
          description="Please try again."
          action={<Button onClick={() => setReload((n) => n + 1)}>Try again</Button>}
        />
      ) : rows && rows.length === 0 ? (
        <EmptyState
          icon={<Shapes />}
          title="No officer types yet"
          description="Add the kinds of officers your departments have."
        />
      ) : (
        <Table label="Officer types">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Code</TableHead>
              <TableHead>Officers</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(rows ?? []).map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <span className="font-medium text-fg">{row.name.en ?? row.name.gu}</span>
                  {row.name.en && row.name.gu ? (
                    <span className="block text-xs text-fg-muted" lang="gu">
                      {row.name.gu}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="font-mono text-xs">{row.code}</TableCell>
                <TableCell className="tabular-nums">{row.counts.officers}</TableCell>
                <TableCell>
                  <Badge tone={row.isActive ? 'success' : 'neutral'}>
                    {row.isActive ? 'Active' : 'Inactive'}
                  </Badge>
                </TableCell>
                <TableCell>
                  {row.canManage ? (
                    <span className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => open(row)}>
                        Edit
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void toggle(row)}>
                        {row.isActive ? 'Deactivate' : 'Activate'}
                      </Button>
                    </span>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog
        open={editing !== null}
        onClose={() => {
          if (dirty && !window.confirm('Discard your changes?')) return;
          setEditing(null);
        }}
        title={editing?.row ? 'Edit officer type' : 'Add officer type'}
      >
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4" noValidate>
          {errors.form ? (
            <p
              role="alert"
              className="rounded-field border border-danger-600 bg-danger-50 px-3 py-2 text-sm text-danger-800"
            >
              {errors.form}
            </p>
          ) : null}
          {editing?.row ? (
            <p className="text-sm text-fg-muted">
              Code <span className="font-mono">{editing.row.code}</span> (cannot be changed).
            </p>
          ) : (
            <Input
              label="Code"
              name="typeCode"
              required
              maxLength={64}
              value={values.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              hint='Capital letters, digits, "_" or "-", e.g. TALATI.'
              error={errors.code}
            />
          )}
          <Input
            label="Name in English"
            name="typeNameEn"
            maxLength={200}
            value={values.nameEn}
            onChange={(e) => set({ nameEn: e.target.value })}
            error={errors.name}
          />
          <Input
            label="Name in Gujarati"
            name="typeNameGu"
            lang="gu"
            maxLength={200}
            value={values.nameGu}
            onChange={(e) => set({ nameGu: e.target.value })}
            hint="At least one of the two names is required."
          />
          <Textarea
            label="Description in English (optional)"
            name="typeDescriptionEn"
            rows={2}
            maxLength={2000}
            value={values.descriptionEn}
            onChange={(e) => set({ descriptionEn: e.target.value })}
          />
          <Textarea
            label="Description in Gujarati (optional)"
            name="typeDescriptionGu"
            lang="gu"
            rows={2}
            maxLength={2000}
            value={values.descriptionGu}
            onChange={(e) => set({ descriptionGu: e.target.value })}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editing?.row ? 'Save' : 'Add officer type'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
