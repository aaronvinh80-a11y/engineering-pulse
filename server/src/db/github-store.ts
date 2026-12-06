import type { Database, Statement } from 'better-sqlite3';
import type { IsoTimestamp } from '../time.js';

export interface RepositoryRecord {
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
}

export interface RepositoryCoverage extends RepositoryRecord {
  readonly historyStart: IsoTimestamp | null;
  readonly completeThrough: IsoTimestamp | null;
  readonly lastSyncId: string | null;
}

export interface PullRequestRecord {
  readonly id: number;
  readonly repoId: number;
  readonly number: number;
  readonly authorLogin: string;
  readonly authorIsBot: boolean;
  readonly draft: boolean;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
  readonly closedAt: IsoTimestamp | null;
  readonly mergedAt: IsoTimestamp | null;
}

export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';

export interface ReviewRecord {
  readonly id: number;
  readonly reviewerLogin: string;
  readonly reviewerIsBot: boolean;
  readonly state: ReviewState;
  readonly submittedAt: IsoTimestamp;
}

export interface CommentRecord {
  readonly id: number;
  readonly authorLogin: string;
  readonly authorIsBot: boolean;
  readonly createdAt: IsoTimestamp;
}

export interface IssueRecord {
  readonly id: number;
  readonly repoId: number;
  readonly number: number;
  readonly authorLogin: string;
  readonly authorIsBot: boolean;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
  readonly closedAt: IsoTimestamp | null;
}

/** Per-PR sync bookkeeping, used to decide what needs refetching. */
export interface PullRequestSyncState {
  readonly number: number;
  readonly updatedAt: IsoTimestamp;
  readonly closedAt: IsoTimestamp | null;
  readonly mergedAt: IsoTimestamp | null;
  readonly hasSize: boolean;
  readonly reviewsSyncedAt: IsoTimestamp | null;
  readonly reviewsEtag: string | null;
  readonly commentsSyncedAt: IsoTimestamp | null;
}

const bit = (value: boolean): 0 | 1 => (value ? 1 : 0);

/**
 * Writes and reads synced GitHub data. Every write is idempotent:
 * - rows are keyed by GitHub IDs and upserted, so replays and overlapping pages are harmless;
 * - list upserts never overwrite a row with an older `updated_at`;
 * - a PR's reviews (or comments) are replaced as a set, together with its bookkeeping,
 *   in one transaction.
 */
export class GitHubStore {
  private readonly upsertRepositoryStmt: Statement;
  private readonly findRepositoryStmt: Statement;
  private readonly upsertPullRequestStmt: Statement;
  private readonly setSizeStmt: Statement;
  private readonly deleteReviewsStmt: Statement;
  private readonly insertReviewStmt: Statement;
  private readonly markReviewsSyncedStmt: Statement;
  private readonly deleteCommentsStmt: Statement;
  private readonly insertCommentStmt: Statement;
  private readonly markCommentsSyncedStmt: Statement;
  private readonly upsertIssueStmt: Statement;
  private readonly syncStateStmt: Statement;
  private readonly reviewedPrsStmt: Statement;

  constructor(private readonly db: Database) {
    this.upsertRepositoryStmt = db.prepare(`
      INSERT INTO repositories (id, owner, name, full_name, default_branch)
      VALUES (@id, @owner, @name, @fullName, @defaultBranch)
      ON CONFLICT (id) DO UPDATE SET
        owner = excluded.owner, name = excluded.name,
        full_name = excluded.full_name, default_branch = excluded.default_branch`);
    this.findRepositoryStmt = db.prepare(`
      SELECT id, owner, name, full_name AS fullName, default_branch AS defaultBranch,
             history_start AS historyStart, complete_through AS completeThrough,
             last_sync_id AS lastSyncId
      FROM repositories WHERE full_name = ?`);
    this.upsertPullRequestStmt = db.prepare(`
      INSERT INTO pull_requests
        (id, repo_id, number, author_login, author_is_bot, draft,
         created_at, updated_at, closed_at, merged_at)
      VALUES
        (@id, @repoId, @number, @authorLogin, @authorIsBot, @draft,
         @createdAt, @updatedAt, @closedAt, @mergedAt)
      ON CONFLICT (id) DO UPDATE SET
        author_login = excluded.author_login, author_is_bot = excluded.author_is_bot,
        draft = excluded.draft, created_at = excluded.created_at,
        updated_at = excluded.updated_at, closed_at = excluded.closed_at,
        merged_at = excluded.merged_at
      WHERE excluded.updated_at >= pull_requests.updated_at`);
    this.setSizeStmt = db.prepare(`
      UPDATE pull_requests SET additions = ?, deletions = ? WHERE repo_id = ? AND number = ?`);
    this.deleteReviewsStmt = db.prepare(
      'DELETE FROM pr_reviews WHERE repo_id = ? AND pr_number = ?',
    );
    this.insertReviewStmt = db.prepare(`
      INSERT INTO pr_reviews
        (id, repo_id, pr_number, reviewer_login, reviewer_is_bot, state, submitted_at)
      VALUES (@id, @repoId, @prNumber, @reviewerLogin, @reviewerIsBot, @state, @submittedAt)
      ON CONFLICT (id) DO UPDATE SET
        repo_id = excluded.repo_id, pr_number = excluded.pr_number,
        reviewer_login = excluded.reviewer_login, reviewer_is_bot = excluded.reviewer_is_bot,
        state = excluded.state, submitted_at = excluded.submitted_at`);
    this.markReviewsSyncedStmt = db.prepare(`
      UPDATE pull_requests SET reviews_synced_at = ?, reviews_etag = ?
      WHERE repo_id = ? AND number = ?`);
    this.deleteCommentsStmt = db.prepare(
      'DELETE FROM pr_comments WHERE repo_id = ? AND pr_number = ?',
    );
    this.insertCommentStmt = db.prepare(`
      INSERT INTO pr_comments (id, repo_id, pr_number, author_login, author_is_bot, created_at)
      VALUES (@id, @repoId, @prNumber, @authorLogin, @authorIsBot, @createdAt)
      ON CONFLICT (id) DO UPDATE SET
        repo_id = excluded.repo_id, pr_number = excluded.pr_number,
        author_login = excluded.author_login, author_is_bot = excluded.author_is_bot,
        created_at = excluded.created_at`);
    this.markCommentsSyncedStmt = db.prepare(`
      UPDATE pull_requests SET comments_synced_at = ? WHERE repo_id = ? AND number = ?`);
    this.upsertIssueStmt = db.prepare(`
      INSERT INTO issues
        (id, repo_id, number, author_login, author_is_bot, created_at, updated_at, closed_at)
      VALUES
        (@id, @repoId, @number, @authorLogin, @authorIsBot, @createdAt, @updatedAt, @closedAt)
      ON CONFLICT (id) DO UPDATE SET
        author_login = excluded.author_login, author_is_bot = excluded.author_is_bot,
        created_at = excluded.created_at, updated_at = excluded.updated_at,
        closed_at = excluded.closed_at
      WHERE excluded.updated_at >= issues.updated_at`);
    this.syncStateStmt = db.prepare(`
      SELECT number, updated_at AS updatedAt, closed_at AS closedAt, merged_at AS mergedAt,
             additions IS NOT NULL AS hasSize, reviews_synced_at AS reviewsSyncedAt,
             reviews_etag AS reviewsEtag, comments_synced_at AS commentsSyncedAt
      FROM pull_requests WHERE repo_id = ? ORDER BY number`);
    // A qualifying review: submitted by a human who is not the PR author (see PLAN.md §4).
    // For merged PRs only reviews before the merge count: a review left after merging did not
    // gate the merge, so such a PR still needs its comments to be classified.
    this.reviewedPrsStmt = db.prepare(`
      SELECT DISTINCT r.pr_number AS number
      FROM pr_reviews r
      JOIN pull_requests p ON p.repo_id = r.repo_id AND p.number = r.pr_number
      WHERE r.repo_id = ? AND r.reviewer_is_bot = 0 AND r.reviewer_login <> p.author_login
        AND (p.merged_at IS NULL OR r.submitted_at < p.merged_at)`);
  }

  upsertRepository(repo: RepositoryRecord): void {
    this.upsertRepositoryStmt.run(repo);
  }

  findRepository(fullName: string): RepositoryCoverage | undefined {
    return this.findRepositoryStmt.get(fullName) as RepositoryCoverage | undefined;
  }

  /** Upserts one page of PRs atomically. Rows older than what is stored are skipped. */
  upsertPullRequests(pullRequests: readonly PullRequestRecord[]): void {
    this.db.transaction(() => {
      for (const pr of pullRequests) {
        this.upsertPullRequestStmt.run({
          ...pr,
          authorIsBot: bit(pr.authorIsBot),
          draft: bit(pr.draft),
        });
      }
    })();
  }

  setPullRequestSize(repoId: number, number: number, additions: number, deletions: number): void {
    this.setSizeStmt.run(additions, deletions, repoId, number);
  }

  /** Replaces a PR's full review set and records when (and with which ETag) it was fetched. */
  replaceReviews(
    repoId: number,
    prNumber: number,
    reviews: readonly ReviewRecord[],
    fetched: { readonly at: IsoTimestamp; readonly etag: string | null },
  ): void {
    this.db.transaction(() => {
      this.deleteReviewsStmt.run(repoId, prNumber);
      for (const review of reviews) {
        this.insertReviewStmt.run({
          ...review,
          repoId,
          prNumber,
          reviewerIsBot: bit(review.reviewerIsBot),
        });
      }
      this.markReviewsSyncedStmt.run(fetched.at, fetched.etag, repoId, prNumber);
    })();
  }

  /** Records that the stored review set is still current (GitHub answered 304 Not Modified). */
  markReviewsUnchanged(repoId: number, prNumber: number, at: IsoTimestamp, etag: string): void {
    this.markReviewsSyncedStmt.run(at, etag, repoId, prNumber);
  }

  /** Replaces a PR's conversation-comment metadata (never bodies) as one set. */
  replaceComments(
    repoId: number,
    prNumber: number,
    comments: readonly CommentRecord[],
    fetchedAt: IsoTimestamp,
  ): void {
    this.db.transaction(() => {
      this.deleteCommentsStmt.run(repoId, prNumber);
      for (const comment of comments) {
        this.insertCommentStmt.run({
          ...comment,
          repoId,
          prNumber,
          authorIsBot: bit(comment.authorIsBot),
        });
      }
      this.markCommentsSyncedStmt.run(fetchedAt, repoId, prNumber);
    })();
  }

  /** Upserts one page of issues atomically. Rows older than what is stored are skipped. */
  upsertIssues(issues: readonly IssueRecord[]): void {
    this.db.transaction(() => {
      for (const issue of issues) {
        this.upsertIssueStmt.run({ ...issue, authorIsBot: bit(issue.authorIsBot) });
      }
    })();
  }

  /**
   * Numbers of PRs with at least one qualifying (human, non-author) review; for merged PRs,
   * one submitted before the merge.
   */
  prNumbersReviewedBeforeMerge(repoId: number): Set<number> {
    const rows = this.reviewedPrsStmt.all(repoId) as { number: number }[];
    return new Set(rows.map((row) => row.number));
  }

  pullRequestSyncStates(repoId: number): PullRequestSyncState[] {
    const rows = this.syncStateStmt.all(repoId) as (Omit<PullRequestSyncState, 'hasSize'> & {
      hasSize: 0 | 1;
    })[];
    return rows.map((row) => ({ ...row, hasSize: row.hasSize === 1 }));
  }
}
