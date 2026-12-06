import type { Database } from 'better-sqlite3';
import { toIsoTimestamp } from '../time.js';
import { MIGRATIONS, type Migration } from './migrations/index.js';

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

function assertOrdered(migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new MigrationError(
        `Migration "${migration.name}" has version ${migration.version}; expected ${index + 1}`,
      );
    }
  });
}

export function currentSchemaVersion(db: Database): number {
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
    version: number | null;
  };
  return row.version ?? 0;
}

/**
 * Applies pending migrations in order, each in its own transaction together with its
 * bookkeeping row, so a failed migration leaves the database at the previous version.
 * Returns the versions applied (empty when already up to date).
 */
export function migrate(db: Database, migrations: readonly Migration[] = MIGRATIONS): number[] {
  assertOrdered(migrations);
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  const current = currentSchemaVersion(db);
  if (current > migrations.length) {
    throw new MigrationError(
      `Database schema version ${current} is newer than this build supports (${migrations.length})`,
    );
  }

  const record = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );
  const applied: number[] = [];
  for (const migration of migrations.slice(current)) {
    db.transaction(() => {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, toIsoTimestamp(new Date()));
    })();
    applied.push(migration.version);
  }
  return applied;
}

export const LATEST_SCHEMA_VERSION = MIGRATIONS.length;
