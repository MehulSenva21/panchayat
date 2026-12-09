'use client';

import { cn } from '@gp/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isActive, navigation } from '@/lib/navigation';

/** Desktop: one row that wraps (long and Gujarati labels never get cut). Mobile: a vertical list. */
export function NavLinks({
  orientation,
  onNavigate,
}: {
  orientation: 'horizontal' | 'vertical';
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  return (
    <ul
      className={cn(
        orientation === 'horizontal' ? '-mx-3 flex flex-wrap gap-x-1 py-1' : 'flex flex-col gap-0.5',
      )}
    >
      {navigation.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? 'page' : undefined}
              onClick={onNavigate}
              className={cn(
                'flex min-h-11 items-center rounded-field px-3 py-2 text-sm font-medium transition-colors',
                active
                  ? 'bg-primary-50 text-primary-800'
                  : 'text-fg-muted hover:bg-surface-muted hover:text-fg',
              )}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
