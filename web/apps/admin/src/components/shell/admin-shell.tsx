'use client';

import { Dialog } from '@gp/ui';
import { type ReactNode, useCallback, useState } from 'react';
import { Brand } from './brand';
import { SidebarNav } from './sidebar-nav';
import { Topbar } from './topbar';

/**
 * Admin layout: fixed sidebar from the lg breakpoint, a navigation drawer below it,
 * a sticky top bar, and the main content area. Rendered only for a signed-in official.
 */
export interface ShellUser {
  name: string | null;
  /** Masked, e.g. ******3210. */
  phone: string;
}

export function AdminShell({
  children,
  visible,
  user,
}: {
  children: ReactNode;
  /** Navigation hrefs this official's permissions cover (display only). */
  visible: readonly string[];
  user: ShellUser;
}) {
  const [navigationOpen, setNavigationOpen] = useState(false);
  const closeNavigation = useCallback(() => setNavigationOpen(false), []);
  const openNavigation = useCallback(() => setNavigationOpen(true), []);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <aside className="hidden border-r border-border bg-surface lg:block">
        <div className="sticky top-0 flex h-dvh flex-col">
          <div className="flex min-h-16 items-center border-b border-border px-4">
            <Brand />
          </div>
          <nav aria-label="Main" className="flex-1 overflow-y-auto p-3">
            <SidebarNav visible={visible} />
          </nav>
        </div>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-col">
        <Topbar onOpenNavigation={openNavigation} user={user} />
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 focus:outline-none sm:px-6 lg:px-8 lg:py-8"
        >
          {children}
        </main>
      </div>

      <Dialog
        open={navigationOpen}
        onClose={closeNavigation}
        title="Navigation"
        placement="left"
        closeLabel="Close navigation"
      >
        <nav aria-label="Main">
          <SidebarNav visible={visible} onNavigate={closeNavigation} />
        </nav>
      </Dialog>
    </div>
  );
}
