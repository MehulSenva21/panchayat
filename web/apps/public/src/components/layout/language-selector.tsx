'use client';

import { type LanguageCode } from '@gp/types';
import { cn } from '@gp/ui';
import { useSyncExternalStore } from 'react';
import {
  INTERFACE_LANGUAGE,
  readLanguagePreference,
  subscribeToLanguagePreference,
  writeLanguagePreference,
} from '@/lib/language-preference';

const options: readonly { code: LanguageCode; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'gu', label: 'ગુજરાતી' },
];

/**
 * English / ગુજરાતી toggle. It stores the choice; switching the page content waits for the
 * translation work, so selecting Gujarati does not change the text yet.
 */
export function LanguageSelector({ className }: { className?: string }) {
  const selected = useSyncExternalStore(
    subscribeToLanguagePreference,
    readLanguagePreference,
    () => INTERFACE_LANGUAGE,
  );

  return (
    <div
      role="group"
      aria-label="Language / ભાષા"
      className={cn('inline-flex rounded-field border border-border-strong bg-surface p-0.5', className)}
    >
      {options.map((option) => (
        <button
          key={option.code}
          type="button"
          lang={option.code}
          aria-pressed={selected === option.code}
          onClick={() => writeLanguagePreference(option.code)}
          className={cn(
            'min-h-9 rounded-[calc(var(--radius-field)-2px)] px-3 py-1 text-sm font-medium transition-colors',
            selected === option.code
              ? 'bg-primary-600 text-white'
              : 'text-fg-muted hover:bg-surface-muted hover:text-fg',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
