import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json. Requires Vite 8.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    setupFiles: ['./test/setup-env.ts'],
    projects: [
      {
        // Pure logic: no database, no HTTP server
        extends: true,
        test: {
          name: 'unit',
          include: [
            'test/unit/**/*.spec.ts',
            'test/rules/**/*.spec.ts',
            'test/integration/**/*.spec.ts',
          ],
          sequence: { groupOrder: 0 },
        },
      },
      {
        // Whole app over HTTP, against the test database
        extends: true,
        test: {
          name: 'e2e',
          // e2e and db share the test database: run one after the other
          sequence: { groupOrder: 2 },
          include: ['test/**/*.e2e-spec.ts'],
          globalSetup: ['./test/global-setup.ts'],
          fileParallelism: false,
        },
      },
      {
        // Database constraints and repository SQL, against the test database
        extends: true,
        test: {
          name: 'db',
          sequence: { groupOrder: 1 },
          include: ['test/**/*.db-spec.ts'],
          globalSetup: ['./test/global-setup.ts'],
          fileParallelism: false,
        },
      },
      {
        // README walkthroughs: tests that also print each step
        extends: true,
        test: {
          name: 'scenario',
          sequence: { groupOrder: 3 },
          include: ['test/scenarios/*.scenario.ts'],
          globalSetup: ['./test/global-setup.ts'],
          fileParallelism: false,
        },
      },
    ],
  },
});
