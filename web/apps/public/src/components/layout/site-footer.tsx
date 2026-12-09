import Link from 'next/link';
import { navigation } from '@/lib/navigation';

/** Contact details are placeholders: nothing is shown until the Panchayat publishes real details. */
const contactPlaceholders = ['Office address', 'Phone', 'Email', 'Office hours'] as const;

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-border bg-surface">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-10 sm:px-6 md:grid-cols-2 lg:grid-cols-[1.2fr_2fr_1.2fr] lg:px-8">
        <div>
          <p className="text-base font-semibold text-fg">Gram Panchayat</p>
          <p className="mt-2 max-w-sm text-sm text-fg-muted">
            Information about the Panchayat&apos;s work will be published on this website.
          </p>
        </div>

        <nav aria-label="Footer">
          <h2 className="text-sm font-semibold text-fg">Pages</h2>
          <ul className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {navigation.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className="inline-flex min-h-8 items-center rounded-sm text-sm text-fg-muted hover:text-fg hover:underline"
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div>
          <h2 className="text-sm font-semibold text-fg">Contact</h2>
          <dl className="mt-3 space-y-3 text-sm">
            {contactPlaceholders.map((label) => (
              <div key={label}>
                <dt className="font-medium text-fg">{label}</dt>
                <dd className="text-fg-subtle">Not yet published</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      <div className="border-t border-border">
        <p className="mx-auto max-w-7xl px-4 py-4 text-xs text-fg-muted sm:px-6 lg:px-8">
          Digital Gram Panchayat Transparency Platform
        </p>
      </div>
    </footer>
  );
}
