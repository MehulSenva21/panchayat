import Link from 'next/link';

const TABS = [
  { href: '/officers', label: 'Officers' },
  { href: '/officers/types', label: 'Officer types' },
] as const;

/** Tabs of the Department Officers section. */
export function OfficersTabs({ current }: { current: (typeof TABS)[number]['href'] }) {
  return (
    <nav aria-label="Department officers" className="mb-6 flex flex-wrap gap-1 border-b border-border">
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab.href === current ? 'page' : undefined}
          className={
            tab.href === current
              ? '-mb-px border-b-2 border-primary-600 px-3 py-2 text-sm font-medium text-fg'
              : 'px-3 py-2 text-sm text-fg-muted hover:text-fg'
          }
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
