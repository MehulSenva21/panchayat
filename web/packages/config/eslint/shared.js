// @ts-check
/** Rules shared by every workspace; same choices as server/eslint.config.mjs. */
export const sharedRules = {
  rules: {
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
  },
};

/** Type-aware linting against the workspace's own tsconfig.json. */
export function typeChecked(tsconfigRootDir) {
  return {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir },
    },
  };
}

/** Plain JavaScript config files (postcss.config.mjs etc.) are outside the TypeScript project. */
export const javascriptFiles = {
  files: ['**/*.{js,mjs,cjs}'],
};
