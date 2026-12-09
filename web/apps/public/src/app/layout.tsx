import { SkipLink } from '@gp/ui';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { notoSans, notoSansGujarati } from '@/lib/fonts';
import { INTERFACE_LANGUAGE } from '@/lib/language-preference';
import '@/styles/globals.css';

export const metadata: Metadata = {
  title: { default: 'Gram Panchayat Transparency Portal', template: '%s · Gram Panchayat' },
  description: 'Public information from the Digital Gram Panchayat Transparency Platform.',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page is rendered per request, so that Next.js can add this request's CSP nonce to its
  // scripts (see src/proxy.ts). A page prerendered at build time would have none and not run.
  await connection();
  return (
    <html lang={INTERFACE_LANGUAGE} className={`${notoSans.variable} ${notoSansGujarati.variable}`}>
      <body className="flex min-h-dvh flex-col">
        <SkipLink />
        <SiteHeader />
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 focus:outline-none sm:px-6 lg:px-8 lg:py-12"
        >
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
