import type { Database } from 'better-sqlite3';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { GitHubStore } from '../src/db/github-store.js';
import { SyncRunStore } from '../src/db/sync-run-store.js';
import { GitHubClient } from '../src/github/client.js';
import { GitHubError } from '../src/github/errors.js';
import { needsReviews, planSync, RepoNotPublicError, SyncService } from '../src/github/sync.js';
import { migratedDb, rows, ts } from './db-helpers.js';
import { bot, FakeGitHub, human, json, type RawPull } from './fake-github.js';
import { TEST_SECRETS } from './helpers.js';

const HISTORY_DAYS = 30; // floor = 2026-11-01T00:00:00Z for the first sync below

function rawPull(number: number, fields: Partial<RawPull>): RawPull {
  return {
    id: 1000 + number,
    number,
    user: human('alice'),
    draft: false,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    closed_at: null,
    merged_at: null,
    additions: 10,
    deletions: 2,
    ...fields,
  };
}

/** A small repository whose expected sync result is worked out by hand in each test. */
function seed(fake: FakeGitHub): void {
  fake.pulls = [
    // Created before the window, merged inside it, reviewed by bob.
    rawPull(1, {
      created_at: '2026-10-20T00:00:00Z',
      updated_at: '2026-11-05T00:00:00Z',
      closed_at: '2026-11-05T00:00:00Z',
      merged_at: '2026-11-05T00:00:00Z',
    }),
    // Merged, no review, but carol commented ("commented only").
    rawPull(2, {
      created_at: '2026-11-09T00:00:00Z',
      updated_at: '2026-11-10T00:00:00Z',
      closed_at: '2026-11-10T00:00:00Z',
      merged_at: '2026-11-10T00:00:00Z',
    }),
    // Merged with no review and no human feedback.
    rawPull(3, {
      created_at: '2026-11-11T00:00:00Z',
      updated_at: '2026-11-12T00:00:00Z',
      closed_at: '2026-11-12T00:00:00Z',
      merged_at: '2026-11-12T00:00:00Z',
    }),
    // Open since 2025 and idle: only the "all open PRs" listing finds it.
    rawPull(4, { created_at: '2025-01-01T00:00:00Z', updated_at: '2025-02-01T00:00:00Z' }),
    // Closed unmerged before the window: must not be fetched.
    rawPull(5, {
      created_at: '2026-08-01T00:00:00Z',
      updated_at: '2026-09-01T00:00:00Z',
      closed_at: '2026-09-01T00:00:00Z',
    }),
    // Open, only a self-review.
    rawPull(6, { created_at: '2026-11-18T00:00:00Z', updated_at: '2026-11-20T00:00:00Z' }),
    // Merged, reviewed by a bot only.
    rawPull(7, {
      created_at: '2026-11-14T00:00:00Z',
      updated_at: '2026-11-15T00:00:00Z',
      closed_at: '2026-11-15T00:00:00Z',
      merged_at: '2026-11-15T00:00:00Z',
    }),
  ];
  fake.reviews.set(1, [
    { id: 1, user: human('bob'), state: 'APPROVED', submitted_at: '2026-11-04T00:00:00Z' },
  ]);
  fake.reviews.set(6, [
    { id: 6, user: human('alice'), state: 'COMMENTED', submitted_at: '2026-11-19T00:00:00Z' },
  ]);
  fake.reviews.set(7, [
    { id: 7, user: bot('copilot'), state: 'COMMENTED', submitted_at: '2026-11-14T06:00:00Z' },
  ]);
  fake.comments.set(2, [{ id: 21, user: human('carol'), created_at: '2026-11-09T12:00:00Z' }]);
  fake.comments.set(3, [
    { id: 31, user: human('alice'), created_at: '2026-11-11T12:00:00Z' },
    { id: 32, user: bot('ci'), created_at: '2026-11-11T13:00:00Z' },
  ]);
  fake.issues = [
    {
      id: 500,
      number: 100,
      user: human('dave'),
      created_at: '2026-11-03T00:00:00Z',
      updated_at: '2026-11-04T00:00:00Z',
      closed_at: '2026-11-04T00:00:00Z',
    },
    {
      id: 501,
      number: 101,
      user: human('erin'),
      created_at: '2025-03-01T00:00:00Z',
      updated_at: '2025-03-01T00:00:00Z',
      closed_at: null,
    },
    {
      id: 502,
      number: 102,
      user: human('frank'),
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-08-01T00:00:00Z',
      closed_at: '2026-08-01T00:00:00Z',
    },
  ];
}

let db: Database;
let fake: FakeGitHub;
let now: Date;
let service: SyncService;
let github: GitHubStore;

beforeEach(() => {
  db = migratedDb();
  fake = new FakeGitHub();
  seed(fake);
  now = new Date('2026-12-01T12:00:00Z');
  github = new GitHubStore(db);
  service = new SyncService({
    github,
    runs: new SyncRunStore(db),
    createClient: () =>
      new GitHubClient({
        token: TEST_SECRETS.githubToken,
        fetch: fake.fetch,
        sleep: () => Promise.resolve(),
        now: () => now.getTime(),
      }),
    logger: pino({ level: 'silent' }),
    now: () => now,
  });
});

async function sync(historyDays = HISTORY_DAYS) {
  const started = await service.start('fastify', 'fastify', historyDays);
  await started.done;
  const run = service.get(started.run.id);
  if (run === undefined) throw new Error('run missing');
  return run;
}

const ids = (table: string, column = 'number') => rows(db, table).map((row) => row[column]);

describe('backfill sync', () => {
  it('stores exactly the activity inside the history window plus all open items', async () => {
    const run = await sync();

    expect(run).toMatchObject({ status: 'succeeded', mode: 'backfill', errorCode: null });
    expect(ids('pull_requests').sort()).toEqual([1, 2, 3, 4, 6, 7]);
    expect(ids('issues').sort()).toEqual([100, 101]);
    expect(ids('pr_reviews', 'id')).toEqual([1, 6, 7]);
    // Comments only for merged PRs without a qualifying review: #2 and #3 (#7 has a bot review only).
    expect(ids('pr_comments', 'id')).toEqual([21, 31, 32]);
    expect(github.findRepository('fastify/fastify')).toMatchObject({
      historyStart: '2026-11-01T00:00:00.000Z',
      completeThrough: '2026-12-01T12:00:00.000Z',
      lastSyncId: run.id,
    });
  });

  it('includes PRs created before the window but merged inside it', async () => {
    await sync();
    const [pr1] = rows(db, 'pull_requests');
    expect(pr1).toMatchObject({
      number: 1,
      created_at: '2026-10-20T00:00:00.000Z',
      merged_at: '2026-11-05T00:00:00.000Z',
      additions: 10,
      deletions: 2,
    });
  });

  it('stops paging the PR list once it passes the history floor', async () => {
    await sync();
    // Sorted by updated desc with 2 per page: [6,7] [3,2] [1,5] — #5 is older, so page 4 is never read.
    const allPulls = fake.calls.filter(
      (call) => call.path.endsWith('/pulls') && call.query.get('state') === 'all',
    );
    expect(allPulls.map((call) => call.query.get('page') ?? '1')).toEqual(['1', '2', '3']);
  });

  it('fetches sizes for merged PRs and comments only where needed', async () => {
    const run = await sync();
    expect(run.stats).toMatchObject({
      sizesFetched: 4,
      reviewSetsFetched: 6,
      commentSetsFetched: 3,
      rejectedRecords: 0,
      missingUpstream: 0,
    });
    expect(run.stats?.requests).toBe(fake.calls.length);
  });
});

describe('incremental sync', () => {
  it('costs far fewer requests when nothing changed', async () => {
    const first = await sync();
    const before = fake.calls.length;
    now = new Date('2026-12-02T12:00:00Z');
    const second = await sync();

    expect(second).toMatchObject({ status: 'succeeded', mode: 'incremental' });
    const requests = fake.calls.length - before;
    // repo (1) + changed PRs (1 page) + open PRs (1) + changed issues (1)
    // + open issues (2 pages: the issues API also lists the 2 open PRs)
    // + review checks for the 2 open PRs, both 304 Not Modified (2) = 8.
    expect(requests).toBe(8);
    expect(second.stats).toMatchObject({ requests: 8, notModified: 2, reviewSetsFetched: 0 });
    expect(requests).toBeLessThan(first.stats?.requests ?? 0);
  });

  it('picks up a new review on a previously synced PR', async () => {
    await sync();
    fake.reviews.get(6)?.push({
      id: 60,
      user: human('bob'),
      state: 'APPROVED',
      submitted_at: '2026-12-02T10:00:00Z',
    });
    const pr6 = fake.pulls.find((pr) => pr.number === 6);
    if (pr6) pr6.updated_at = '2026-12-02T10:00:00Z';
    now = new Date('2026-12-02T12:00:00Z');
    await sync();
    expect(ids('pr_reviews', 'id')).toEqual([1, 6, 7, 60]);
  });

  it('still catches a new review on an open PR whose updated_at did not move', async () => {
    await sync();
    fake.reviews.get(6)?.push({
      id: 61,
      user: human('bob'),
      state: 'CHANGES_REQUESTED',
      submitted_at: '2026-12-02T10:00:00Z',
    });
    now = new Date('2026-12-02T12:00:00Z');
    await sync();
    expect(ids('pr_reviews', 'id')).toContain(61);
  });

  it('extends history with a backfill when an earlier floor is requested', async () => {
    await sync(30);
    now = new Date('2026-12-02T12:00:00Z');
    const run = await sync(120);
    expect(run.mode).toBe('backfill');
    expect(ids('pull_requests')).toContain(5);
    expect(github.findRepository('fastify/fastify')?.historyStart).toBe('2026-08-04T00:00:00.000Z');
  });
});

describe('failures and retries', () => {
  it('fails without advancing coverage, and a retry completes without duplicates', async () => {
    // Three 500s exhaust the client's attempts for one request; the next sync succeeds.
    fake.override(/\/pulls\/2\/reviews$/, () => json({}, { status: 500 }), 3);
    const failed = await sync();
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'UPSTREAM_UNAVAILABLE' });
    expect(github.findRepository('fastify/fastify')).toMatchObject({
      historyStart: null,
      completeThrough: null,
    });

    const retried = await sync();
    expect(retried).toMatchObject({ status: 'succeeded', mode: 'backfill' });
    expect(ids('pull_requests').sort()).toEqual([1, 2, 3, 4, 6, 7]);
    expect(ids('pr_reviews', 'id')).toEqual([1, 6, 7]);
    expect(github.findRepository('fastify/fastify')?.completeThrough).toBe(
      '2026-12-01T12:00:00.000Z',
    );
  });

  it('records rate-limit failures with the retry time', async () => {
    const reset = Math.floor(now.getTime() / 1000) + 3600;
    fake.override(/\/reviews$/, () =>
      json(
        {},
        {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
        },
      ),
    );
    const run = await sync();
    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('UPSTREAM_RATE_LIMITED');
    expect(run.errorMessage).toContain('retry after 2026-12-01T13:00:01.000Z');
  });

  it('counts and skips invalid records and deleted PRs', async () => {
    fake.pulls.push({
      ...rawPull(8, { updated_at: '2026-11-25T00:00:00Z' }),
      created_at: null as unknown as string,
    });
    fake.override(/\/pulls\/3\/reviews$/, () => json({ message: 'Not Found' }, { status: 404 }));
    const run = await sync();
    expect(run.status).toBe('succeeded');
    // The invalid PR is open, so it is seen (and rejected) in both PR listings.
    expect(run.stats).toMatchObject({ rejectedRecords: 2, missingUpstream: 1 });
    expect(ids('pull_requests')).not.toContain(8);
  });

  it('marks a sync interrupted on shutdown', async () => {
    fake.override(
      /\/issues$/,
      (_call, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const started = await service.start('fastify', 'fastify', HISTORY_DAYS);
    while (fake.callsTo(/\/issues$/).length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await service.shutdown();
    expect(service.get(started.run.id)).toMatchObject({
      status: 'failed',
      errorCode: 'INTERRUPTED',
    });
    expect(github.findRepository('fastify/fastify')?.completeThrough).toBeNull();
  });
});

describe('starting syncs', () => {
  it('returns the running sync instead of starting a second one', async () => {
    const [a, b] = await Promise.all([
      service.start('fastify', 'fastify', HISTORY_DAYS),
      service.start('Fastify', 'FASTIFY', HISTORY_DAYS),
    ]);
    expect(b.run.id).toBe(a.run.id);
    await a.done;
    expect(rows(db, 'sync_runs')).toHaveLength(1);
  });

  it('refuses private repositories', async () => {
    fake.repo.private = true;
    await expect(service.start('fastify', 'fastify', 30)).rejects.toBeInstanceOf(
      RepoNotPublicError,
    );
    expect(rows(db, 'sync_runs')).toHaveLength(0);
  });

  it('reports a repository that does not exist', async () => {
    fake.override(/^\/repos\/fastify\/fastify$/, () =>
      json({ message: 'Not Found' }, { status: 404 }),
    );
    const error = await service.start('fastify', 'fastify', 30).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).code).toBe('UPSTREAM_NOT_FOUND');
  });
});

describe('planSync', () => {
  const floor = ts('2026-11-01T00:00:00Z');

  it('backfills when nothing has been synced', () => {
    expect(planSync(undefined, floor)).toEqual({
      mode: 'backfill',
      historyFloor: floor,
      listFloor: floor,
    });
  });

  it('runs incrementally from five minutes before the last checkpoint', () => {
    expect(
      planSync(
        { historyStart: ts('2026-10-01T00:00:00Z'), completeThrough: ts('2026-12-01T12:00:00Z') },
        floor,
      ),
    ).toEqual({
      mode: 'incremental',
      historyFloor: '2026-10-01T00:00:00.000Z',
      listFloor: '2026-12-01T11:55:00.000Z',
    });
  });

  it('backfills when an earlier floor than the covered history is requested', () => {
    expect(
      planSync(
        { historyStart: ts('2026-11-15T00:00:00Z'), completeThrough: ts('2026-12-01T12:00:00Z') },
        floor,
      ).mode,
    ).toBe('backfill');
  });
});

describe('needsReviews', () => {
  const cutoff = ts('2026-11-24T00:00:00Z');
  const base = {
    number: 1,
    updatedAt: ts('2026-11-01T00:00:00Z'),
    closedAt: ts('2026-11-02T00:00:00Z'),
    mergedAt: null,
    hasSize: true,
    reviewsSyncedAt: ts('2026-11-03T00:00:00Z'),
    reviewsEtag: null,
    commentsSyncedAt: null,
  };

  it('skips closed PRs that have not changed since their reviews were fetched', () => {
    expect(needsReviews(base, cutoff)).toBe(false);
  });

  it.each([
    ['never fetched', { reviewsSyncedAt: null }],
    ['updated after the fetch', { updatedAt: ts('2026-11-04T00:00:00Z') }],
    ['still open', { closedAt: null }],
    ['closed recently', { closedAt: ts('2026-11-25T00:00:00Z') }],
  ])('refetches when %s', (_label, change) => {
    expect(needsReviews({ ...base, ...change }, cutoff)).toBe(true);
  });
});
