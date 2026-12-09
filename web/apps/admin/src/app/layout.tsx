import { SkipLink } from '@gp/ui';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { notoSans, notoSansGujarati } from '@/lib/fonts';
import '@/styles/globals.css';

export const metadata: Metadata = {
  title: { default: 'Gram Panchayat Admin', template: '%s · Gram Panchayat Admin' },
  description: 'Administration website of the Digital Gram Panchayat Transparency Platform.',
  // Staff-only website: keep it out of search engines.
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page is rendered per request, so that Next.js can add this request's CSP nonce to its
  // scripts (see src/proxy.ts). A page prerendered at build time would have none and not run.
  await connection();
  return (
    // The interface text is English for now; content in Gujarati sets lang="gu" on its own element.
    <html lang="en" className={`${notoSans.variable} ${notoSansGujarati.variable}`}>
      <body>
        <SkipLink />
        {children}
      </body>
    </html>
  );
}
