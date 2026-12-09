'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { Select } from './field';
import {
  PLACE_LEVEL_LABELS,
  PLACE_LEVELS,
  type PlaceLevel,
  type PlaceLoader,
  type PlaceOption,
  type PlaceSelection,
  selectPlace,
} from '../lib/places';

const PUBLIC_LOOKUP: Record<PlaceLevel, string> = {
  STATE: 'states',
  DISTRICT: 'districts',
  TALUKA: 'talukas',
  PANCHAYAT: 'panchayats',
  VILLAGE: 'places',
};

/**
 * Active places from this site's own /places route (public geography of the API, the same data in
 * every form). Villages come from the Panchayat's places.
 */
export const publicPlaceLoader: PlaceLoader = async (level, parentId) => {
  const query = parentId ? `&parent=${encodeURIComponent(parentId)}` : '';
  const response = await fetch(`/places?level=${PUBLIC_LOOKUP[level]}${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`places ${response.status}`);
  const { data } = (await response.json()) as { data: PlaceOption[] | { villages: PlaceOption[] } };
  return Array.isArray(data) ? data : data.villages;
};

const keyOf = (level: PlaceLevel, parent: string | null) => `${level}:${parent ?? ''}`;

export interface PlacePickerProps {
  /** The deepest level offered (e.g. PANCHAYAT for a Panchayat, TALUKA for a taluka). */
  depth: PlaceLevel;
  /** The shallowest level offered (default STATE); the levels above must already be in `value`. */
  from?: PlaceLevel;
  value: PlaceSelection;
  onChange: (value: PlaceSelection) => void;
  /** Where the options come from (default: active places of this site's /places). */
  load?: PlaceLoader;
  /** Error shown under the deepest picker (e.g. from the API). */
  error?: string;
  required?: boolean;
  disabled?: boolean;
  /** Prefix for the select names (several pickers on one page). */
  name?: string;
  /** "Choose …" texts and an "Any …" option for filters. */
  allowAny?: boolean;
  /** Text shown under a level whose list is empty (default "No … here yet."). */
  emptyHint?: (level: PlaceLevel) => string;
}

type ListState = PlaceOption[] | 'error';

/**
 * Cascading place selectors: each list loads when its parent is chosen; changing a place clears
 * everything below it. Shows loading, empty and error (with retry) states. Lists are cached per
 * parent while the picker is shown.
 */
export function PlacePicker({
  depth,
  from = 'STATE',
  value,
  onChange,
  load = publicPlaceLoader,
  error,
  required,
  disabled,
  name = 'place',
  allowAny,
  emptyHint,
}: PlacePickerProps) {
  const levels = PLACE_LEVELS.slice(PLACE_LEVELS.indexOf(from), PLACE_LEVELS.indexOf(depth) + 1);
  const parentOf = (level: PlaceLevel): string | null => {
    const index = PLACE_LEVELS.indexOf(level);
    return index === 0 ? null : (value[PLACE_LEVELS[index - 1]!] ?? null);
  };
  const [lists, setLists] = useState<Record<string, ListState>>({});
  const pending = useRef(new Set<string>());

  // Load every list that is needed and not loaded yet (results arrive asynchronously).
  const needed = levels
    .filter((level) => level === 'STATE' || parentOf(level) !== null)
    .map((level) => ({ level, parent: parentOf(level) }));
  const missing = needed.filter(({ level, parent }) => lists[keyOf(level, parent)] === undefined);
  const missingKey = missing.map(({ level, parent }) => keyOf(level, parent)).join(',');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const inFlight = pending.current;
    for (const { level, parent } of missing) {
      const key = keyOf(level, parent);
      if (inFlight.has(key)) continue;
      inFlight.add(key);
      load(level, parent).then(
        (options) => {
          inFlight.delete(key);
          if (mounted.current) setLists((prev) => ({ ...prev, [key]: options }));
        },
        () => {
          inFlight.delete(key);
          if (mounted.current) setLists((prev) => ({ ...prev, [key]: 'error' }));
        },
      );
    }
    // `missing` is derived from missingKey; `load` is stable per picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingKey]);

  function retry(level: PlaceLevel) {
    const key = keyOf(level, parentOf(level));
    setLists((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {levels.map((level) => {
        const label = PLACE_LEVEL_LABELS[level];
        const parent = parentOf(level);
        const waiting = level !== 'STATE' && parent === null;
        const list = waiting ? undefined : lists[keyOf(level, parent)];
        const loading = !waiting && list === undefined;
        const failed = list === 'error';
        const options = Array.isArray(list) ? list : [];
        const last = level === depth;
        const hint = failed
          ? undefined
          : loading
            ? `Loading ${label.toLowerCase()} list…`
            : !waiting && options.length === 0
              ? (emptyHint?.(level) ?? `No ${label.toLowerCase()} here yet.`)
              : undefined;
        return (
          <div key={level} className="flex flex-col gap-1.5">
            <Select
              label={label}
              name={`${name}-${level.toLowerCase()}`}
              required={required}
              disabled={disabled || waiting || loading || failed || options.length === 0}
              value={value[level] ?? ''}
              onChange={(e) => onChange(selectPlace(value, level, e.target.value))}
              hint={hint}
              error={last ? error : undefined}
              aria-busy={loading || undefined}
            >
              <option value="">
                {allowAny ? `Any ${label.toLowerCase()}` : `Choose a ${label.toLowerCase()}`}
              </option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.inactive ? `${o.name} (inactive)` : o.name}
                </option>
              ))}
            </Select>
            {failed ? (
              <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-700">
                The {label.toLowerCase()} list could not be loaded.
                <Button variant="outline" size="sm" onClick={() => retry(level)}>
                  Try again
                </Button>
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
