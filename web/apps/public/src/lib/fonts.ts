import { Noto_Sans, Noto_Sans_Gujarati } from 'next/font/google';

// Self-hosted at build time by next/font: no request reaches Google from the browser.
export const notoSans = Noto_Sans({ subsets: ['latin'], variable: '--font-noto-sans', display: 'swap' });
export const notoSansGujarati = Noto_Sans_Gujarati({
  subsets: ['gujarati'],
  variable: '--font-noto-gujarati',
  display: 'swap',
});
