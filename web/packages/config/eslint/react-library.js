// @ts-check
import { defineConfig } from 'eslint/config';
import { nextConfig } from './next.js';

/**
 * ESLint config for a shared React package (packages/ui): the same React, React Hooks,
 * accessibility and TypeScript rules as the apps. Only the page-router link rule is off,
 * because a component package has no pages directory for it to check.
 * @param {string} tsconfigRootDir the package directory (import.meta.dirname)
 */
export function reactLibraryConfig(tsconfigRootDir) {
  return defineConfig(nextConfig(tsconfigRootDir), {
    rules: { '@next/next/no-html-link-for-pages': 'off' },
  });
}
