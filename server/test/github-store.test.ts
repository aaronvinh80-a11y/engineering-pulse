import type { Database } from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { GitHubStore } from '../src/db/github-store.js';
import { comment, issue, migratedDb, pr, REPO, review, rows, ts } from './db-helpers.js';

let db: Database;
let store: GitHubStore;

beforeEach(() => {
  db = migratedDb();
  store = new GitHubStore(db);
  store.upsertRepository(REPO);
});

describe('repositories', () => {
  it('finds a repository case-insensitively with empty coverage', () => {
    expect(store.findRepository('Fastify/FASTIFY')).toEqual({
      ...REPO,
      historyStart: null,
      completeThrough: null,
      lastSyncId: null,
    });
  });

  it('updates metadata on re-upsert without duplicating', () => {
    store.upsertRepository({ ...REPO, defaultBranch: 'next' });
    expect(rows(db, 'repositories')).toHaveLength(1);
    expect(store.findRepository(REPO.fullName)?.defaultBranch).toBe('next');
  });
});

describe('pull requests', () => {
  it('stores the same PR once, across and within batches', () => {
    store.upsertPullRequests([pr({ number: 1 }), pr({ number: 1 }), pr({ number: 2 })]);
    store.upsertPullRequests([pr({ number: 1 })]);
    expect(rows(db, 'pull_requests')).toHaveLength(2);
  });

  it('applies newer data and ignores older data', () => {
    store.upsertPullRequests([pr({ number: 1, updatedAt: ts('2026-11-05T00:00:00Z') })]);
    store.upsertPullRequests([
      pr({
        number: 1,
        updatedAt: ts('2026-11-06T00:00:00Z'),
        mergedAt: ts('2026-11-06T00:00:00Z'),
        closedAt: ts('2026-11-06T00:00:00Z'),
      }),
    ]);
    store.upsertPullRequests([pr({ number: 1, updatedAt: ts('2026-11-04T00:00:00Z') })]);

    const [row] = rows(db, 'pull_requests');
    expect(row).toMatchObject({
      updated_at: '2026-11-06T00:00:00.000Z',
      merged_at: '2026-11-06T00:00:00.000Z',
    });
  });

  it('keeps size and sync bookkeeping when the PR is re-listed', () => {
    store.upsertPullRequests([pr({ number: 1 })]);
    store.setPullRequestSize(REPO.id, 1, 30, 12);
    store.replaceReviews(REPO.id, 1, [], { at: ts('2026-11-03T00:00:00Z'), etag: '"abc"' });
    store.upsertPullRequests([pr({ number: 1, updatedAt: ts('2026-11-07T00:00:00Z') })]);

    expect(store.pullRequestSyncStates(REPO.id)).toEqual([
      {
        number: 1,
        updatedAt: '2026-11-07T00:00:00.000Z',
        closedAt: null,
        mergedAt: null,
        hasSize: true,
        reviewsSyncedAt: '2026-11-03T00:00:00.000Z',
        reviewsEtag: '"abc"',
        commentsSyncedAt: null,
      },
    ]);
  });

  it('rejects a PR for an unknown repository (foreign key)', () => {
    expect(() => {
      store.upsertPullRequests([pr({ number: 1, repoId: 999 })]);
    }).toThrow(/FOREIGN KEY/);
  });

  it('rejects non-canonical timestamps at the database level', () => {
    expect(() => {
      store.upsertPullRequests([
        pr({ number: 1, createdAt: '2026-11-01T10:00:00Z' as ReturnType<typeof ts> }),
      ]);
    }).toThrow(/CHECK constraint/);
  });

  it('writes a batch atomically: one bad row rolls back the page', () => {
    expect(() => {
      store.upsertPullRequests([
        pr({ number: 1 }),
        pr({ number: 2, createdAt: 'not-a-date' as ReturnType<typeof ts> }),
      ]);
    }).toThrow();
    expect(rows(db, 'pull_requests')).toHaveLength(0);
  });
});

describe('reviews', () => {
  beforeEach(() => {
    store.upsertPullRequests([pr({ number: 1 }), pr({ number: 2 })]);
  });

  it('replaces the review set and records fetch time and ETag', () => {
    const fetched = { at: ts('2026-11-03T00:00:00Z'), etag: '"v1"' };
    store.replaceReviews(REPO.id, 1, [review({ id: 1 }), review({ id: 2 })], fetched);
    store.replaceReviews(REPO.id, 1, [review({ id: 2, state: 'DISMISSED' })], {
      at: ts('2026-11-04T00:00:00Z'),
      etag: '"v2"',
    });

    expect(rows(db, 'pr_reviews')).toEqual([
      expect.objectContaining({ id: 2, pr_number: 1, state: 'DISMISSED' }),
    ]);
    expect(store.pullRequestSyncStates(REPO.id)[0]).toMatchObject({
      reviewsSyncedAt: '2026-11-04T00:00:00.000Z',
      reviewsEtag: '"v2"',
    });
  });

  it('stores a review listed twice (overlapping pages) once', () => {
    store.replaceReviews(REPO.id, 1, [review({ id: 7 }), review({ id: 7 })], {
      at: ts('2026-11-03T00:00:00Z'),
      etag: null,
    });
    expect(rows(db, 'pr_reviews')).toHaveLength(1);
  });

  it('keeps several reviews by the same reviewer as separate rows', () => {
    store.replaceReviews(
      REPO.id,
      1,
      [review({ id: 1, state: 'CHANGES_REQUESTED' }), review({ id: 2, state: 'APPROVED' })],
      { at: ts('2026-11-03T00:00:00Z'), etag: null },
    );
    expect(rows(db, 'pr_reviews')).toHaveLength(2);
  });

  it('does not touch other PRs', () => {
    const at = ts('2026-11-03T00:00:00Z');
    store.replaceReviews(REPO.id, 1, [review({ id: 1 })], { at, etag: null });
    store.replaceReviews(REPO.id, 2, [review({ id: 2 })], { at, etag: null });
    store.replaceReviews(REPO.id, 1, [], { at, etag: null });
    expect(rows(db, 'pr_reviews').map((row) => row.id)).toEqual([2]);
  });

  it('is atomic: a failing replacement keeps the old set and bookkeeping', () => {
    store.replaceReviews(REPO.id, 1, [review({ id: 1 })], {
      at: ts('2026-11-03T00:00:00Z'),
      etag: '"v1"',
    });
    expect(() => {
      store.replaceReviews(
        REPO.id,
        1,
        [review({ id: 2 }), review({ id: 3, state: 'PENDING' as 'APPROVED' })],
        { at: ts('2026-11-04T00:00:00Z'), etag: '"v2"' },
      );
    }).toThrow(/CHECK constraint/);

    expect(rows(db, 'pr_reviews').map((row) => row.id)).toEqual([1]);
    expect(store.pullRequestSyncStates(REPO.id)[0]).toMatchObject({
      reviewsSyncedAt: '2026-11-03T00:00:00.000Z',
      reviewsEtag: '"v1"',
    });
  });

  it('records a 304 Not Modified without changing reviews', () => {
    store.replaceReviews(REPO.id, 1, [review({ id: 1 })], {
      at: ts('2026-11-03T00:00:00Z'),
      etag: '"v1"',
    });
    store.markReviewsUnchanged(REPO.id, 1, ts('2026-11-05T00:00:00Z'), '"v1"');
    expect(rows(db, 'pr_reviews')).toHaveLength(1);
    expect(store.pullRequestSyncStates(REPO.id)[0]?.reviewsSyncedAt).toBe(
      '2026-11-05T00:00:00.000Z',
    );
  });
});

describe('comments', () => {
  it('replaces comment metadata for one PR and records the fetch time', () => {
    store.upsertPullRequests([pr({ number: 1 })]);
    store.replaceComments(
      REPO.id,
      1,
      [comment({ id: 1 }), comment({ id: 2 })],
      ts('2026-11-03T00:00:00Z'),
    );
    store.replaceComments(REPO.id, 1, [comment({ id: 2 })], ts('2026-11-04T00:00:00Z'));
    expect(rows(db, 'pr_comments').map((row) => row.id)).toEqual([2]);
    expect(store.pullRequestSyncStates(REPO.id)[0]?.commentsSyncedAt).toBe(
      '2026-11-04T00:00:00.000Z',
    );
  });
});

describe('prNumbersReviewedBeforeMerge', () => {
  it('counts human, non-author reviews, and for merged PRs only those before the merge', () => {
    const merged = ts('2026-11-03T00:00:00Z');
    store.upsertPullRequests([
      pr({ number: 1 }), // open, reviewed by bob
      pr({ number: 2, mergedAt: merged, closedAt: merged }), // reviewed before merge
      pr({ number: 3, mergedAt: merged, closedAt: merged }), // reviewed only after merge
      pr({ number: 4 }), // reviewed only by a bot
      pr({ number: 5 }), // reviewed only by its author
    ]);
    const fetched = { at: ts('2026-11-05T00:00:00Z'), etag: null };
    store.replaceReviews(REPO.id, 1, [review({ id: 1 })], fetched);
    store.replaceReviews(
      REPO.id,
      2,
      [review({ id: 2, submittedAt: ts('2026-11-02T00:00:00Z') })],
      fetched,
    );
    store.replaceReviews(
      REPO.id,
      3,
      [review({ id: 3, submittedAt: ts('2026-11-04T00:00:00Z') })],
      fetched,
    );
    store.replaceReviews(
      REPO.id,
      4,
      [review({ id: 4, reviewerLogin: 'ci[bot]', reviewerIsBot: true })],
      fetched,
    );
    store.replaceReviews(REPO.id, 5, [review({ id: 5, reviewerLogin: 'alice' })], fetched);
    expect([...store.prNumbersReviewedBeforeMerge(REPO.id)].sort()).toEqual([1, 2]);
  });
});

describe('issues', () => {
  it('deduplicates and ignores older data', () => {
    store.upsertIssues([issue({ number: 5 }), issue({ number: 5 })]);
    store.upsertIssues([
      issue({
        number: 5,
        updatedAt: ts('2026-11-09T00:00:00Z'),
        closedAt: ts('2026-11-09T00:00:00Z'),
      }),
    ]);
    store.upsertIssues([issue({ number: 5, updatedAt: ts('2026-11-02T00:00:00Z') })]);
    const all = rows(db, 'issues');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ closed_at: '2026-11-09T00:00:00.000Z' });
  });
});
