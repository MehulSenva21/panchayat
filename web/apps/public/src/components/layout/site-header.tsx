import Link from 'next/link';
import { AccountLink } from './account-link';
import { LanguageSelector } from './language-selector';
import { LogoPlaceholder } from './logo-placeholder';
import { MobileNav } from './mobile-nav';
import { NavLinks } from './nav-links';

export function SiteHeader() {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
        <Link href="/" className="flex min-w-0 items-center gap-3 rounded-field">
          <LogoPlaceholder />
          <span className="min-w-0">
            <span className="block text-base font-semibold text-fg">Gram Panchayat</span>
            <span className="block text-xs text-fg-muted">Transparency Portal</span>
          </span>
        </Link>
        <div className="flex shrink-0 items-center gap-2">
          {/* Below sm the selector lives in the menu drawer; hide a wrapper (not the component) so no display utilities collide. */}
          <div className="hidden sm:block">
            <LanguageSelector />
          </div>
          <AccountLink />
          <div className="lg:hidden">
            <MobileNav />
          </div>
        </div>
      </div>
      <div className="hidden border-t border-border lg:block">
        <nav aria-label="Main" className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <NavLinks orientation="horizontal" />
        </nav>
      </div>
    </header>
  );
}
