'use client';

import { Camera, UserRound } from 'lucide-react';
import { type ChangeEvent, useEffect, useId, useRef, useState } from 'react';
import { cn } from '../lib/cn';
import { Button } from './button';
import { Dialog } from './dialog';

/** What a finished upload or removal reports back. */
export type PhotoChangeResult<T> = { ok: true; data: T } | { ok: false; code: string; status: number };

export interface ProfilePhotoEditorProps<T> {
  /** Same-origin session endpoint: GET shows the photo, PUT (multipart `photo`) replaces it, DELETE removes it. */
  endpoint: string;
  /** Changes whenever the photo changes (used to bypass the browser cache); null when there is no photo. */
  version: string | null;
  /** Name used for the image's alt text and the initials of the default avatar. */
  name: string | null;
  /** Accepted types for <input accept> and the browser-side check (the server checks the content). */
  accept: readonly string[];
  maxBytes: number;
  /** Called with the server's `data` after a successful upload or removal. */
  onChanged: (data: T) => void;
  /** Called when the session has ended. */
  onSignedOut?: () => void;
  className?: string;
  /**
   * For an image of a record rather than of the signed-in person (e.g. a department logo): the
   * multipart field, the word used in messages, the line under the buttons and a square frame.
   */
  record?: { field: string; noun: string; note: string; alt: string };
}

const MESSAGES: Record<string, string> = {
  PAYLOAD_TOO_LARGE: 'The photo is larger than 5 MB. Choose a smaller photo.',
  FILE_TYPE_NOT_ALLOWED: 'Only JPEG, PNG and WebP photos can be used.',
  IMAGE_INVALID: 'This photo could not be read. Choose another photo at least 64 × 64 pixels.',
  RATE_LIMITED: 'Too many photo changes. Please wait a while and try again.',
  SERVICE_UNAVAILABLE: 'Photo uploads are not available right now. Please try again later.',
  REFRESH_IN_PROGRESS: 'Please try again.',
  NETWORK_ERROR: 'The photo could not be sent. Check your connection and try again.',
};
const SIGNED_OUT = new Set([
  'SESSION_INVALID',
  'UNAUTHENTICATED',
  'REFRESH_TOKEN_REUSED',
  'ACCOUNT_SUSPENDED',
]);

function initialsOf(name: string | null): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

/** Sends the request with XMLHttpRequest, which (unlike fetch) reports upload progress. */
function send<T>(
  method: 'PUT' | 'DELETE',
  url: string,
  body: FormData | null,
  onProgress?: (percent: number) => void,
): Promise<PhotoChangeResult<T>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.responseType = 'json';
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      };
    }
    xhr.onload = () => {
      const response = xhr.response as { data?: T; error?: { code?: string } } | null;
      if (xhr.status >= 200 && xhr.status < 300 && response?.data !== undefined) {
        resolve({ ok: true, data: response.data });
      } else {
        resolve({ ok: false, status: xhr.status, code: response?.error?.code ?? `HTTP_${xhr.status}` });
      }
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, code: 'NETWORK_ERROR' });
    xhr.send(body);
  });
}

/**
 * Profile photo: shows the current photo (or initials), lets the person choose a new one, preview
 * it, upload it with progress, or remove the current one. The browser checks type and size first
 * for quick feedback; the server checks the content and is what decides.
 */
export function ProfilePhotoEditor<T>({
  endpoint,
  version,
  name,
  accept,
  maxBytes,
  onChanged,
  onSignedOut,
  className,
  record,
}: ProfilePhotoEditorProps<T>) {
  const noun = record?.noun ?? 'photo';
  const the = record ? `The ${noun}` : 'Your photo';
  const messages: Record<string, string> = record
    ? {
        ...MESSAGES,
        PAYLOAD_TOO_LARGE: `The ${noun} is larger than 5 MB. Choose a smaller image.`,
        FILE_TYPE_NOT_ALLOWED: 'Only JPEG, PNG and WebP images can be used.',
        IMAGE_INVALID: 'This image could not be read. Choose another image at least 64 × 64 pixels.',
        RATE_LIMITED: `Too many ${noun} changes. Please wait a while and try again.`,
        SERVICE_UNAVAILABLE: 'Image uploads are not available right now. Please try again later.',
        NETWORK_ERROR: `The ${noun} could not be sent. Check your connection and try again.`,
      }
    : MESSAGES;
  const inputId = useId();
  const statusId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** The photo version whose image failed to load (then the default avatar is shown). */
  const [brokenVersion, setBrokenVersion] = useState<string | null>(null);

  // The preview's object URL is made when a file is chosen and released when it is replaced,
  // cancelled or saved, and when the editor goes away.
  const previewRef = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  function showPreview(file: File | null) {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = file ? URL.createObjectURL(file) : null;
    setChosen(file);
    setPreview(previewRef.current);
  }

  function reset() {
    showPreview(null);
    setProgress(null);
    if (input.current) input.current.value = '';
  }

  function fail(code: string) {
    if (SIGNED_OUT.has(code)) {
      setError('Your session has ended. Please sign in again.');
      onSignedOut?.();
      return;
    }
    setError(messages[code] ?? `The ${noun} could not be saved. Please try again.`);
  }

  function onChoose(event: ChangeEvent<HTMLInputElement>) {
    setError(null);
    setStatus(null);
    const file = event.target.files?.[0] ?? null;
    if (!file) return;
    if (!accept.includes(file.type)) {
      reset();
      setError(messages.FILE_TYPE_NOT_ALLOWED ?? null);
      return;
    }
    if (file.size > maxBytes) {
      reset();
      setError(messages.PAYLOAD_TOO_LARGE ?? null);
      return;
    }
    showPreview(file);
  }

  async function upload() {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    setProgress(0);
    const form = new FormData();
    form.append(record?.field ?? 'photo', chosen);
    const result = await send<T>('PUT', endpoint, form, setProgress);
    setBusy(false);
    if (result.ok) {
      reset();
      setStatus(`${the} has been saved.`);
      onChanged(result.data);
    } else {
      setProgress(null);
      fail(result.code);
    }
  }

  async function remove() {
    setConfirmRemove(false);
    setBusy(true);
    setError(null);
    const result = await send<T>('DELETE', endpoint, null);
    setBusy(false);
    if (result.ok) {
      setStatus(`${the} has been removed.`);
      onChanged(result.data);
    } else {
      fail(result.code);
    }
  }

  const current =
    version && brokenVersion !== version ? `${endpoint}?v=${encodeURIComponent(version)}` : null;
  const shown = preview ?? current;
  const label = record ? record.alt : name ? `Profile photo of ${name}` : 'Your profile photo';

  return (
    <div className={cn('flex flex-col gap-4 sm:flex-row sm:items-start', className)}>
      <div
        className={cn(
          'relative size-28 shrink-0 overflow-hidden border border-border bg-surface-muted',
          record ? 'rounded-card' : 'rounded-full',
        )}
      >
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- private, session-checked image; not for next/image
          <img
            src={shown}
            alt={preview ? `Preview of the new ${noun}` : label}
            className={cn('size-full', record ? 'object-contain' : 'object-cover')}
            onError={() => {
              if (!preview) setBrokenVersion(version);
            }}
          />
        ) : (
          <span
            role="img"
            aria-label={`${label}: no ${noun} yet`}
            className="flex size-full items-center justify-center text-3xl font-semibold text-fg-muted"
          >
            {(!record && initialsOf(name)) || <UserRound aria-hidden className="size-12" />}
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-sm text-fg-muted">
          {record?.note ?? 'JPEG, PNG or WebP, up to 5 MB. Only you can see your photo.'}
        </p>
        <input
          ref={input}
          id={inputId}
          type="file"
          accept={accept.join(',')}
          className="sr-only"
          onChange={onChoose}
          disabled={busy}
          aria-describedby={statusId}
        />
        <div className="flex flex-wrap gap-2">
          {chosen ? (
            <>
              <Button size="sm" loading={busy} onClick={() => void upload()}>
                Save {noun}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
                <Camera aria-hidden className="size-4" />
                {version ? `Change ${noun}` : `Add ${noun}`}
              </Button>
              {version ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRemove(true)}>
                  Remove {noun}
                </Button>
              ) : null}
            </>
          )}
        </div>
        {progress !== null ? (
          <div className="flex items-center gap-2">
            <progress
              className="h-2 w-full max-w-xs overflow-hidden rounded-full accent-primary-600"
              max={100}
              value={progress}
              aria-label="Upload progress"
            />
            <span className="text-xs tabular-nums text-fg-muted">{progress}%</span>
          </div>
        ) : null}
        <div id={statusId} aria-live="polite" className="text-sm empty:hidden">
          {error ? (
            <p role="alert" className="font-medium text-danger-700">
              {error}
            </p>
          ) : status ? (
            <p className="text-success-700">{status}</p>
          ) : chosen ? (
            <p className="text-fg-muted">Preview shown. Select Save {noun} to use it.</p>
          ) : null}
        </div>
      </div>

      <Dialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title={record ? `Remove the ${noun}?` : 'Remove your photo?'}
        description={`${the} will be deleted. You can add a new one at any time.`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmRemove(false)}>
              Keep {noun}
            </Button>
            <Button variant="danger" onClick={() => void remove()}>
              Remove {noun}
            </Button>
          </>
        }
      />
    </div>
  );
}
