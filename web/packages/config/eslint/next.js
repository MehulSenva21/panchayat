// @ts-check
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import { javascriptFiles, sharedRules, typeChecked } from './shared.js';

/**
 * ESLint config for a Next.js app (apps/*): Next.js core web vitals + React + accessibility rules,
 * plus the same type-aware TypeScript rules as the shared packages.
 * @param {string} tsconfigRootDir the app directory (import.meta.dirname)
 */
export function nextConfig(tsconfigRootDir) {
  return defineConfig(
    globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'eslint.config.js']),
    nextVitals,
    nextTypescript,
    tseslint.configs.recommendedTypeChecked,
    typeChecked(tsconfigRootDir),
    sharedRules,
    { ...javascriptFiles, extends: [tseslint.configs.disableTypeChecked] },
    {
      // node:test's describe/it return promises the runner itself awaits; this rule only.
      files: ['**/*.test.ts'],
      rules: { '@typescript-eslint/no-floating-promises': 'off' },
    },
    prettier,
  );
}
