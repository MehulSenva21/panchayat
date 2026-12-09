'use client';

import { cn } from '@gp/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isActive, navigation } from '@/lib/navigation';

export function SidebarNav({ visible, onNavigate }: { visible: readonly string[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="flex flex-col gap-0.5">
      {navigation
        .filter((item) => visible.includes(item.href))
        .map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={onNavigate}
                className={cn(
                  'flex min-h-10 items-center gap-3 rounded-field px-3 py-2 text-sm font-medium transition-colors',
                  active
                    ? 'bg-primary-50 text-primary-800'
                    : 'text-fg-muted hover:bg-surface-muted hover:text-fg',
                )}
              >
                <Icon aria-hidden="true" className="size-5 shrink-0" />
                <span className="min-w-0">{item.label}</span>
              </Link>
            </li>
          );
        })}
    </ul>
  );
}
