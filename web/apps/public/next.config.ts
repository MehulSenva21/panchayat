import type { NextConfig } from 'next';

/**
 * Baseline security headers for every response. Pages get their Content-Security-Policy (with a
 * per-request nonce) and Strict-Transport-Security from src/proxy.ts; the JSON session endpoints,
 * which the proxy skips, get a policy that allows nothing (the value of NON_DOCUMENT_CSP in
 * @gp/session, repeated here because next.config.ts cannot import TypeScript workspace sources).
 */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The shared packages are published as TypeScript source; Next.js compiles them.
  transpilePackages: ['@gp/api-client', '@gp/session', '@gp/types', '@gp/ui', '@gp/validation'],
  // Next.js writes AGENTS.md files during `next dev`; keep the repository free of generated files.
  agentRules: false,
  experimental: { agentUpgrade: false },
  headers() {
    return Promise.resolve([
      { source: '/:path*', headers: securityHeaders },
      {
        source: '/session/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          },
        ],
      },
    ]);
  },
};

export default nextConfig;
