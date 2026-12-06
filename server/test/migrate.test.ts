import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IN_MEMORY, openDatabase } from '../src/db/connection.js';
import { currentSchemaVersion, LATEST_SCHEMA_VERSION, migrate } from '../src/db/migrate.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tableNames(db: ReturnType<typeof openDatabase>): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

describe('migrate', () => {
  it('applies all migrations to a fresh database', () => {
    const db = openDatabase(IN_MEMORY);
    expect(migrate(db)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(currentSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(tableNames(db)).toEqual([
      'insights',
      'issues',
      'pr_comments',
      'pr_reviews',
      'pull_requests',
      'repositories',
      'schema_migrations',
      'sync_runs',
    ]);
  });

  it('is idempotent: a second run applies nothing', () => {
    const db = openDatabase(IN_MEMORY);
    migrate(db);
    expect(migrate(db)).toEqual([]);
    const count = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    expect(count.n).toBe(LATEST_SCHEMA_VERSION);
  });

  it('survives a restart on a file database (WAL, foreign keys on)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-db-'));
    tempDirs.push(dir);
    const path = join(dir, 'nested', 'pulse.db');

    const first = openDatabase(path);
    expect(migrate(first)).toHaveLength(LATEST_SCHEMA_VERSION);
    expect(first.pragma('journal_mode', { simple: true })).toBe('wal');
    first.close();

    const second = openDatabase(path);
    expect(migrate(second)).toEqual([]);
    expect(second.pragma('foreign_keys', { simple: true })).toBe(1);
    second.close();
  });

  it('rolls back a failing migration and keeps the previous version', () => {
    const db = openDatabase(IN_MEMORY);
    const migrations = [
      { version: 1, name: 'ok', sql: 'CREATE TABLE a (id INTEGER PRIMARY KEY);' },
      {
        version: 2,
        name: 'broken',
        sql: 'CREATE TABLE b (id INTEGER PRIMARY KEY); THIS IS NOT SQL;',
      },
    ];
    expect(() => migrate(db, migrations)).toThrow();
    expect(currentSchemaVersion(db)).toBe(1);
    expect(tableNames(db)).not.toContain('b');
  });

  it('refuses a database newer than the build', () => {
    const db = openDatabase(IN_MEMORY);
    migrate(db);
    db.prepare(
      "INSERT INTO schema_migrations VALUES (99, 'future', '2026-01-01T00:00:00.000Z')",
    ).run();
    expect(() => migrate(db)).toThrow(/newer than this build supports/);
  });

  it('rejects migrations that are not numbered 1..n', () => {
    const db = openDatabase(IN_MEMORY);
    expect(() => migrate(db, [{ version: 2, name: 'gap', sql: '' }])).toThrow(/expected 1/);
  });
});
