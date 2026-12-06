import { describe, expect, it } from 'vitest';
import { AnalyticsStore } from '../src/db/analytics-store.js';
import { GitHubStore } from '../src/db/github-store.js';
import { issue, migratedDb, pr, REPO, review, ts } from './db-helpers.js';

// Mocked: in-memory database.

const SINCE = ts('2026-11-01T00:00:00Z');
const UNTIL = ts('2026-11-15T00:00:00Z');

function setup() {
  const db = migratedDb();
  const github = new GitHubStore(db);
  github.upsertRepository(REPO);
  return { github, analytics: new AnalyticsStore(db) };
}

describe('AnalyticsStore.loadDataset', () => {
  it('loads exactly the PRs and issues a metric over the range can need', () => {
    const { github, analytics } = setup();
    const closed = (at: string) => ({ closedAt: ts(at), mergedAt: ts(at) });
    github.upsertPullRequests([
      pr({ number: 1, createdAt: ts('2026-01-01T00:00:00Z') }), // long open: backlog
      pr({ number: 2, createdAt: ts('2026-10-01T00:00:00Z'), ...closed('2026-11-02T00:00:00Z') }),
      pr({ number: 3, createdAt: ts('2026-10-01T00:00:00Z'), ...closed('2026-10-31T23:59:59Z') }),
      pr({ number: 4, createdAt: ts('2026-11-15T00:00:00Z') }), // created at `until`: outside
      pr({ number: 5, createdAt: ts('2026-11-14T23:59:59Z') }),
    ]);
    github.upsertIssues([
      issue({ number: 1, createdAt: ts('2026-01-01T00:00:00Z') }),
      issue({
        number: 2,
        createdAt: ts('2026-10-01T00:00:00Z'),
        closedAt: ts('2026-10-15T00:00:00Z'),
      }),
    ]);
    const dataset = analytics.loadDataset(REPO.id, SINCE, UNTIL);
    expect(dataset.pullRequests.map((p) => p.number).sort()).toEqual([1, 2, 5]);
    expect(dataset.issues.map((i) => i.number)).toEqual([1]);
  });

  it('loads reviews submitted in the range even on PRs closed before it', () => {
    const { github, analytics } = setup();
    github.upsertPullRequests([
      pr({
        number: 7,
        authorLogin: 'alice',
        closedAt: ts('2026-10-20T00:00:00Z'),
        mergedAt: ts('2026-10-20T00:00:00Z'),
        createdAt: ts('2026-10-01T00:00:00Z'),
      }),
    ]);
    github.replaceReviews(
      REPO.id,
      7,
      [
        review({ id: 1, submittedAt: ts('2026-11-03T00:00:00Z') }),
        review({ id: 2, submittedAt: ts('2026-10-10T00:00:00Z') }),
      ],
      { at: ts('2026-11-04T00:00:00Z'), etag: null },
    );
    const dataset = analytics.loadDataset(REPO.id, SINCE, UNTIL);
    expect(dataset.pullRequests).toEqual([]);
    expect(dataset.reviews).toEqual([
      {
        prNumber: 7,
        prAuthor: 'alice',
        reviewer: 'bob',
        reviewerIsBot: false,
        state: 'APPROVED',
        submittedAt: Date.parse('2026-11-03T00:00:00Z'),
      },
    ]);
  });

  it('maps sizes, flags and comment sync state', () => {
    const { github, analytics } = setup();
    github.upsertPullRequests([pr({ number: 1 }), pr({ number: 2, authorIsBot: true })]);
    github.setPullRequestSize(REPO.id, 1, 30, 12);
    github.replaceComments(REPO.id, 2, [], ts('2026-11-04T00:00:00Z'));
    const [first, second] = [...analytics.loadDataset(REPO.id, SINCE, UNTIL).pullRequests].sort(
      (a, b) => a.number - b.number,
    );
    expect(first).toMatchObject({ sizeLines: 42, authorIsBot: false, commentsSynced: false });
    expect(second).toMatchObject({ sizeLines: null, authorIsBot: true, commentsSynced: true });
  });
});
