import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { TEST_DATABASE_URL } from './test-database-url.js';

/**
 * Runs once before all tests: bring the test database to the latest
 * migration, so tests never run against an old schema.
 */
export default function setup(): void {
  const prismaCli = createRequire(import.meta.url).resolve(
    'prisma/build/index.js',
  );
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: 'pipe',
  });
}
