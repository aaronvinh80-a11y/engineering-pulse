import type { Database } from 'better-sqlite3';
import { GitHubStore } from '../../src/db/github-store.js';
import { SyncRunStore } from '../../src/db/sync-run-store.js';
import { toIsoTimestamp } from '../../src/time.js';
import type { Dataset } from '../../src/metrics/types.js';
import { REPO } from '../db-helpers.js';
import { issues, pullRequests } from './metrics-fixture.js';

const iso = (ms: number) => toIsoTimestamp(new Date(ms));
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

/** Writes the worksheet dataset through the real stores, as a sync would. */
export function seedWorksheet(db: Database): void {
  seedDataset(db, { pullRequests, issues });
}

/** Writes any in-memory dataset through the real stores, as a sync would. */
export function seedDataset(
  db: Database,
  { pullRequests, issues }: Pick<Dataset, 'pullRequests' | 'issues'>,
): void {
  const store = new GitHubStore(db);
  store.upsertRepository(REPO);
  store.upsertPullRequests(
    pullRequests.map((pr) => ({
      id: 10_000 + pr.number,
      repoId: REPO.id,
      number: pr.number,
      authorLogin: pr.author,
      authorIsBot: pr.authorIsBot,
      draft: false,
      createdAt: iso(pr.createdAt),
      updatedAt: toIsoTimestamp('2026-11-30T00:00:00Z'),
      closedAt: isoOrNull(pr.closedAt),
      mergedAt: isoOrNull(pr.mergedAt),
    })),
  );
  const fetched = { at: toIsoTimestamp('2026-11-30T00:00:00Z'), etag: null };
  let reviewId = 1;
  let commentId = 1;
  for (const pr of pullRequests) {
    if (pr.sizeLines !== null) store.setPullRequestSize(REPO.id, pr.number, pr.sizeLines, 0);
    store.replaceReviews(
      REPO.id,
      pr.number,
      pr.reviews.map((review) => ({
        id: reviewId++,
        reviewerLogin: review.reviewer,
        reviewerIsBot: review.reviewerIsBot,
        state: review.state,
        submittedAt: iso(review.submittedAt),
      })),
      fetched,
    );
    if (pr.commentsSynced) {
      store.replaceComments(
        REPO.id,
        pr.number,
        pr.comments.map((comment) => ({
          id: commentId++,
          authorLogin: comment.author,
          authorIsBot: comment.authorIsBot,
          createdAt: iso(comment.createdAt),
        })),
        fetched.at,
      );
    }
  }
  store.upsertIssues(
    issues.map((issue) => ({
      id: 50_000 + issue.number,
      repoId: REPO.id,
      number: issue.number,
      authorLogin: issue.author,
      authorIsBot: issue.authorIsBot,
      createdAt: iso(issue.createdAt),
      updatedAt: toIsoTimestamp('2026-11-30T00:00:00Z'),
      closedAt: isoOrNull(issue.closedAt),
    })),
  );
}

/** Records a sync run; when `succeed` is set, coverage advances as after a real sync. */
export function recordSync(
  db: Database,
  run: { id: string; historyFloor: string; startedAt: string; outcome: 'succeed' | 'fail' | 'run' },
): void {
  const runs = new SyncRunStore(db);
  runs.start({
    id: run.id,
    repoFullName: REPO.fullName,
    mode: 'backfill',
    historyFloor: toIsoTimestamp(run.historyFloor),
    startedAt: toIsoTimestamp(run.startedAt),
  });
  const at = toIsoTimestamp(new Date(Date.parse(run.startedAt) + 60_000));
  if (run.outcome === 'succeed') runs.succeed(run.id, at, {});
  if (run.outcome === 'fail') {
    runs.fail(run.id, { at, code: 'UPSTREAM_TIMEOUT', message: 'timed out', stats: {} });
  }
}
