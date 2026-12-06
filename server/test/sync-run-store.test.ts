import type { Database } from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { GitHubStore } from '../src/db/github-store.js';
import { type NewSyncRun, SyncRunStore } from '../src/db/sync-run-store.js';
import { migratedDb, REPO, ts } from './db-helpers.js';

let db: Database;
let github: GitHubStore;
let runs: SyncRunStore;

beforeEach(() => {
  db = migratedDb();
  github = new GitHubStore(db);
  runs = new SyncRunStore(db);
  github.upsertRepository(REPO);
});

function newRun(overrides: Partial<NewSyncRun> = {}): NewSyncRun {
  return {
    id: 'run-1',
    repoFullName: REPO.fullName,
    mode: 'backfill',
    historyFloor: ts('2026-06-01T00:00:00Z'),
    startedAt: ts('2026-12-01T12:00:00Z'),
    ...overrides,
  };
}

const coverage = () => {
  const repo = github.findRepository(REPO.fullName);
  return {
    historyStart: repo?.historyStart,
    completeThrough: repo?.completeThrough,
    lastSyncId: repo?.lastSyncId,
  };
};

describe('SyncRunStore', () => {
  it('starts a run and reads it back', () => {
    expect(runs.start(newRun())).toMatchObject({
      id: 'run-1',
      status: 'running',
      mode: 'backfill',
      finishedAt: null,
      stats: null,
    });
    expect(runs.findRunning('FASTIFY/fastify')?.id).toBe('run-1');
  });

  it('allows only one running sync per repository', () => {
    runs.start(newRun());
    expect(() => runs.start(newRun({ id: 'run-2' }))).toThrow(/UNIQUE constraint/);
  });

  it('records stage and stats while running', () => {
    runs.start(newRun());
    runs.setStage('run-1', 'reviews', { requests: 12, pullRequests: 40 });
    expect(runs.get('run-1')).toMatchObject({
      stage: 'reviews',
      stats: { requests: 12, pullRequests: 40 },
    });
  });

  it('advances coverage only when a run succeeds', () => {
    runs.start(newRun());
    expect(coverage()).toEqual({ historyStart: null, completeThrough: null, lastSyncId: null });

    runs.succeed('run-1', ts('2026-12-01T12:05:00Z'), { requests: 50 });
    expect(runs.get('run-1')).toMatchObject({
      status: 'succeeded',
      finishedAt: '2026-12-01T12:05:00.000Z',
      stage: null,
    });
    expect(coverage()).toEqual({
      historyStart: '2026-06-01T00:00:00.000Z',
      completeThrough: '2026-12-01T12:00:00.000Z',
      lastSyncId: 'run-1',
    });
  });

  it('leaves coverage unchanged when a run fails', () => {
    runs.start(newRun());
    runs.succeed('run-1', ts('2026-12-01T12:05:00Z'), {});
    runs.start(newRun({ id: 'run-2', mode: 'incremental', startedAt: ts('2026-12-02T12:00:00Z') }));
    runs.fail('run-2', {
      at: ts('2026-12-02T12:01:00Z'),
      code: 'UPSTREAM_RATE_LIMITED',
      message: 'GitHub rate limit exhausted',
      stats: { requests: 3 },
    });

    expect(runs.get('run-2')).toMatchObject({
      status: 'failed',
      errorCode: 'UPSTREAM_RATE_LIMITED',
    });
    expect(coverage()).toEqual({
      historyStart: '2026-06-01T00:00:00.000Z',
      completeThrough: '2026-12-01T12:00:00.000Z',
      lastSyncId: 'run-1',
    });
  });

  it('never shrinks coverage', () => {
    runs.start(newRun());
    runs.succeed('run-1', ts('2026-12-01T12:05:00Z'), {});
    // A later incremental sync with a narrower floor extends freshness but not history.
    runs.start(
      newRun({
        id: 'run-2',
        mode: 'incremental',
        historyFloor: ts('2026-11-30T00:00:00Z'),
        startedAt: ts('2026-12-03T00:00:00Z'),
      }),
    );
    runs.succeed('run-2', ts('2026-12-03T00:01:00Z'), {});
    expect(coverage()).toMatchObject({
      historyStart: '2026-06-01T00:00:00.000Z',
      completeThrough: '2026-12-03T00:00:00.000Z',
    });
  });

  it('refuses to succeed a run that is not running, without touching coverage', () => {
    runs.start(newRun());
    runs.fail('run-1', { at: ts('2026-12-01T12:01:00Z'), code: 'X', message: 'x', stats: {} });
    expect(() => {
      runs.succeed('run-1', ts('2026-12-01T12:02:00Z'), {});
    }).toThrow(/not running/);
    expect(runs.get('run-1')?.status).toBe('failed');
    expect(coverage().completeThrough).toBeNull();
  });

  it('rolls back success if the repository row is missing', () => {
    runs.start(newRun({ repoFullName: 'someone/else' }));
    expect(() => {
      runs.succeed('run-1', ts('2026-12-01T12:05:00Z'), {});
    }).toThrow(/not stored/);
    expect(runs.get('run-1')?.status).toBe('running');
  });

  it('marks runs left running by a previous process as interrupted', () => {
    runs.start(newRun());
    expect(runs.failInterruptedRuns(ts('2026-12-01T13:00:00Z'))).toBe(1);
    expect(runs.get('run-1')).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' });
    expect(coverage().completeThrough).toBeNull();
    // The repository can be synced again afterwards.
    expect(() => runs.start(newRun({ id: 'run-2' }))).not.toThrow();
  });
});
