import type { Config } from 'jest';

/**
 * End-to-end tests: the real Nest app against real PostgreSQL and Redis, started
 * from npm packages by global-setup.mjs (no Docker needed). Files: test/<any folder>/<name>.e2e-spec.ts
 */
const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  testRegex: '.*\\.e2e-spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  globalSetup: '<rootDir>/support/global-setup.mjs',
  globalTeardown: '<rootDir>/support/global-teardown.mjs',
  testTimeout: 30_000,
};

export default config;
