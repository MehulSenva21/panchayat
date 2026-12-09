import type { Config } from 'jest';

/** Unit tests: fast, no database or Redis. Files: src/<any folder>/<name>.spec.ts */
const config: Config = {
  rootDir: 'src',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  collectCoverageFrom: ['**/*.ts', '!generated/**', '!main.ts', '!**/*.module.ts'],
  coverageDirectory: '../coverage',
};

export default config;
