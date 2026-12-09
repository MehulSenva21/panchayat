import type { ReactNode } from 'react';
import { Brand } from './brand';

/** Plain frame for pages outside the console (sign-in, consent, legal texts, access problems). */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface-muted">
      <header className="flex min-h-16 items-center border-b border-border bg-surface px-4 sm:px-6">
        <Brand />
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-2xl flex-1 px-4 py-10 focus:outline-none"
      >
        {children}
      </main>
    </div>
  );
}
