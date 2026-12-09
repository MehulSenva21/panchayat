'use client';

import {
  Breadcrumb,
  type BreadcrumbItem,
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Popover,
} from '@gp/ui';
import { Bell, CircleUserRound, LogOut, Menu, MonitorX, UserRound } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useSignOut } from '@/features/auth/use-sign-out';
import { navigation } from '@/lib/navigation';
import { type ShellUser } from './admin-shell';

function breadcrumbsFor(pathname: string): BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [{ label: 'Dashboard', href: '/' }];
  if (pathname === '/profile') return [...items, { label: 'My profile', href: '/profile' }];
  const section = navigation.find((item) => item.href !== '/' && pathname.startsWith(item.href));
  if (section) items.push({ label: section.label, href: section.href });
  return items;
}

export function Topbar({ onOpenNavigation, user }: { onOpenNavigation: () => void; user: ShellUser }) {
  const pathname = usePathname();
  const { signOut, busy, failed } = useSignOut();

  return (
    <header className="sticky top-0 z-30 flex min-h-16 items-center gap-2 border-b border-border bg-surface/95 px-4 backdrop-blur sm:px-6 lg:px-8">
      <Button
        variant="ghost"
        size="icon"
        className="-ml-2 lg:hidden"
        aria-label="Open navigation"
        onClick={onOpenNavigation}
      >
        <Menu aria-hidden="true" className="size-5" />
      </Button>
      <Breadcrumb items={breadcrumbsFor(pathname)} className="min-w-0 flex-1" />
      <div className="flex shrink-0 items-center gap-1">
        <Popover trigger={<Bell aria-hidden="true" className="size-5" />} triggerLabel="Notifications">
          <h2 className="text-sm font-semibold text-fg">Notifications</h2>
          <p className="mt-1 text-sm text-fg-muted">Notifications are not connected yet.</p>
        </Popover>
        <DropdownMenu
          trigger={<CircleUserRound aria-hidden="true" className="size-5" />}
          triggerLabel="Account menu"
        >
          <DropdownMenuLabel>
            Signed in as {user.name ?? 'an official'} ({user.phone})
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<UserRound />} href="/profile">
            My profile
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<LogOut />} disabled={busy} onSelect={() => void signOut()}>
            Sign out
          </DropdownMenuItem>
          <DropdownMenuItem icon={<MonitorX />} disabled={busy} onSelect={() => void signOut(true)}>
            Sign out of all devices
          </DropdownMenuItem>
        </DropdownMenu>
      </div>
      {failed ? (
        <p
          role="alert"
          className="absolute top-full right-4 mt-1 rounded-field border border-danger-600 bg-danger-50 px-3 py-1 text-sm text-danger-800"
        >
          Could not sign out of all devices. Please try again.
        </p>
      ) : null}
    </header>
  );
}
