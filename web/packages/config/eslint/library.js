// @ts-check
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import { javascriptFiles, sharedRules, typeChecked } from './shared.js';

/**
 * ESLint config for a shared package (packages/*).
 * @param {string} tsconfigRootDir the package directory (import.meta.dirname)
 */
export function libraryConfig(tsconfigRootDir) {
  return defineConfig(
    globalIgnores(['dist/**', 'eslint.config.js']),
    eslint.configs.recommended,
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
