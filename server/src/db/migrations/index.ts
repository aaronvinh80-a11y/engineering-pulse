import { sql as initialSchema } from './001_initial_schema.js';
import { sql as syncRunsByRepo } from './002_sync_runs_by_repo.js';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/**
 * Ordered list of schema migrations. Kept as TypeScript modules rather than .sql files so
 * they ship inside the compiled build with no copy step.
 */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial_schema', sql: initialSchema },
  { version: 2, name: 'sync_runs_by_repo', sql: syncRunsByRepo },
];
