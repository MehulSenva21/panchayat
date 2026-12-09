import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { cn } from '../lib/cn';

export interface BreadcrumbItem {
  label: string;
  /** Omit for the current page (always the last item). */
  href?: string;
}

export function Breadcrumb({
  items,
  label = 'Breadcrumb',
  className,
}: {
  items: readonly BreadcrumbItem[];
  /** Accessible name of the navigation landmark. */
  label?: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={className}>
      <ol className="flex flex-wrap items-center gap-1.5 text-sm text-fg-muted">
        {items.map((item, index) => {
          const isCurrent = index === items.length - 1;
          return (
            <li key={`${index}-${item.label}`} className="inline-flex min-w-0 items-center gap-1.5">
              {index > 0 ? (
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-fg-subtle" />
              ) : null}
              {isCurrent || !item.href ? (
                <span
                  aria-current={isCurrent ? 'page' : undefined}
                  className={cn(isCurrent && 'font-medium text-fg')}
                >
                  {item.label}
                </span>
              ) : (
                <Link href={item.href} className="rounded-sm hover:text-fg hover:underline">
                  {item.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
