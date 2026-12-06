import type { Database } from 'better-sqlite3';
import { IN_MEMORY, openDatabase } from '../src/db/connection.js';
import type {
  CommentRecord,
  IssueRecord,
  PullRequestRecord,
  RepositoryRecord,
  ReviewRecord,
} from '../src/db/github-store.js';
import { migrate } from '../src/db/migrate.js';
import { type IsoTimestamp, toIsoTimestamp } from '../src/time.js';

export function migratedDb(): Database {
  const db = openDatabase(IN_MEMORY);
  migrate(db);
  return db;
}

export const ts = (value: string): IsoTimestamp => toIsoTimestamp(value);

export const REPO: RepositoryRecord = {
  id: 100,
  owner: 'fastify',
  name: 'fastify',
  fullName: 'fastify/fastify',
  defaultBranch: 'main',
};

export function pr(overrides: Partial<PullRequestRecord> & { number: number }): PullRequestRecord {
  return {
    id: 10_000 + overrides.number,
    repoId: REPO.id,
    authorLogin: 'alice',
    authorIsBot: false,
    draft: false,
    createdAt: ts('2026-11-01T10:00:00Z'),
    updatedAt: ts('2026-11-02T10:00:00Z'),
    closedAt: null,
    mergedAt: null,
    ...overrides,
  };
}

export function review(overrides: Partial<ReviewRecord> & { id: number }): ReviewRecord {
  return {
    reviewerLogin: 'bob',
    reviewerIsBot: false,
    state: 'APPROVED',
    submittedAt: ts('2026-11-01T12:00:00Z'),
    ...overrides,
  };
}

export function comment(overrides: Partial<CommentRecord> & { id: number }): CommentRecord {
  return {
    authorLogin: 'carol',
    authorIsBot: false,
    createdAt: ts('2026-11-01T11:00:00Z'),
    ...overrides,
  };
}

export function issue(overrides: Partial<IssueRecord> & { number: number }): IssueRecord {
  return {
    id: 50_000 + overrides.number,
    repoId: REPO.id,
    authorLogin: 'dave',
    authorIsBot: false,
    createdAt: ts('2026-11-01T09:00:00Z'),
    updatedAt: ts('2026-11-01T09:00:00Z'),
    closedAt: null,
    ...overrides,
  };
}

/** Reads all rows of a table as plain objects, ordered by id, for assertions. */
export function rows(db: Database, table: string): Record<string, unknown>[] {
  return db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
}
