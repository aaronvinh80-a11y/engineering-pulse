import type { Database, Statement } from 'better-sqlite3';
import type {
  Dataset,
  Issue,
  PrComment,
  PrReview,
  PullRequest,
  ReviewActivity,
  ReviewState,
} from '../metrics/types.js';
import type { IsoTimestamp } from '../time.js';

/**
 * Every PR or issue a metric over `[since, until)` can need: created before `until` and not
 * closed before `since`. That covers items created, merged or closed in the range and items
 * open at the end of any window inside it. Items closed before `since` cannot affect it.
 */
const relevant = (alias: string): string =>
  `${alias}.repo_id = @repoId AND ${alias}.created_at < @until
   AND (${alias}.closed_at IS NULL OR ${alias}.closed_at >= @since)`;

interface PullRequestRow {
  number: number;
  author: string;
  authorIsBot: 0 | 1;
  createdAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  additions: number | null;
  deletions: number | null;
  commentsSyncedAt: string | null;
}

interface ReviewRow {
  prNumber: number;
  prAuthor: string;
  reviewer: string;
  reviewerIsBot: 0 | 1;
  state: ReviewState;
  submittedAt: string;
}

interface CommentRow {
  prNumber: number;
  author: string;
  authorIsBot: 0 | 1;
  createdAt: string;
}

interface IssueRow {
  number: number;
  author: string;
  authorIsBot: 0 | 1;
  createdAt: string;
  closedAt: string | null;
}

export interface RepositorySummaryRow {
  readonly fullName: string;
  readonly historyStart: IsoTimestamp | null;
  readonly completeThrough: IsoTimestamp | null;
}

const ms = (value: string): number => Date.parse(value);
const msOrNull = (value: string | null): number | null => (value === null ? null : ms(value));

function groupBy<T>(rows: readonly T[], key: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const list = groups.get(key(row));
    if (list === undefined) groups.set(key(row), [row]);
    else list.push(row);
  }
  return groups;
}

/** Read-only queries for analytics. All are bounded by the requested range and indexed. */
export class AnalyticsStore {
  private readonly pullRequestsStmt: Statement;
  private readonly prReviewsStmt: Statement;
  private readonly prCommentsStmt: Statement;
  private readonly reviewsInRangeStmt: Statement;
  private readonly issuesStmt: Statement;
  private readonly repositoriesStmt: Statement;

  constructor(db: Database) {
    this.pullRequestsStmt = db.prepare(`
      SELECT number, author_login AS author, author_is_bot AS authorIsBot,
             created_at AS createdAt, closed_at AS closedAt, merged_at AS mergedAt,
             additions, deletions, comments_synced_at AS commentsSyncedAt
      FROM pull_requests p WHERE ${relevant('p')}`);
    const reviewColumns = `r.pr_number AS prNumber, p.author_login AS prAuthor,
      r.reviewer_login AS reviewer, r.reviewer_is_bot AS reviewerIsBot, r.state,
      r.submitted_at AS submittedAt`;
    this.prReviewsStmt = db.prepare(`
      SELECT ${reviewColumns}
      FROM pull_requests p
      JOIN pr_reviews r ON r.repo_id = p.repo_id AND r.pr_number = p.number
      WHERE ${relevant('p')}`);
    this.prCommentsStmt = db.prepare(`
      SELECT c.pr_number AS prNumber, c.author_login AS author, c.author_is_bot AS authorIsBot,
             c.created_at AS createdAt
      FROM pull_requests p
      JOIN pr_comments c ON c.repo_id = p.repo_id AND c.pr_number = p.number
      WHERE ${relevant('p')}`);
    // Reviews submitted in the range, on any PR (a PR closed earlier can still be reviewed).
    this.reviewsInRangeStmt = db.prepare(`
      SELECT ${reviewColumns}
      FROM pr_reviews r
      JOIN pull_requests p ON p.repo_id = r.repo_id AND p.number = r.pr_number
      WHERE r.repo_id = @repoId AND r.submitted_at >= @since AND r.submitted_at < @until`);
    this.issuesStmt = db.prepare(`
      SELECT number, author_login AS author, author_is_bot AS authorIsBot,
             created_at AS createdAt, closed_at AS closedAt
      FROM issues i WHERE ${relevant('i')}`);
    this.repositoriesStmt = db.prepare(`
      SELECT full_name AS fullName, history_start AS historyStart,
             complete_through AS completeThrough
      FROM repositories ORDER BY full_name`);
  }

  /** Loads everything the metrics need for `[since, until)` as plain records. */
  loadDataset(repoId: number, since: IsoTimestamp, until: IsoTimestamp): Dataset {
    const params = { repoId, since, until };
    const reviewsByPr = groupBy(this.prReviewsStmt.all(params) as ReviewRow[], (r) => r.prNumber);
    const commentsByPr = groupBy(
      this.prCommentsStmt.all(params) as CommentRow[],
      (c) => c.prNumber,
    );

    const pullRequests = (this.pullRequestsStmt.all(params) as PullRequestRow[]).map(
      (row): PullRequest => ({
        number: row.number,
        author: row.author,
        authorIsBot: row.authorIsBot === 1,
        createdAt: ms(row.createdAt),
        closedAt: msOrNull(row.closedAt),
        mergedAt: msOrNull(row.mergedAt),
        sizeLines:
          row.additions === null || row.deletions === null ? null : row.additions + row.deletions,
        reviews: (reviewsByPr.get(row.number) ?? []).map((review): PrReview => ({
          reviewer: review.reviewer,
          reviewerIsBot: review.reviewerIsBot === 1,
          state: review.state,
          submittedAt: ms(review.submittedAt),
        })),
        comments: (commentsByPr.get(row.number) ?? []).map((comment): PrComment => ({
          author: comment.author,
          authorIsBot: comment.authorIsBot === 1,
          createdAt: ms(comment.createdAt),
        })),
        commentsSynced: row.commentsSyncedAt !== null,
      }),
    );

    const reviews = (this.reviewsInRangeStmt.all(params) as ReviewRow[]).map(
      (row): ReviewActivity => ({
        prNumber: row.prNumber,
        prAuthor: row.prAuthor,
        reviewer: row.reviewer,
        reviewerIsBot: row.reviewerIsBot === 1,
        state: row.state,
        submittedAt: ms(row.submittedAt),
      }),
    );

    const issues = (this.issuesStmt.all(params) as IssueRow[]).map((row): Issue => ({
      number: row.number,
      author: row.author,
      authorIsBot: row.authorIsBot === 1,
      createdAt: ms(row.createdAt),
      closedAt: msOrNull(row.closedAt),
    }));

    return { pullRequests, reviews, issues };
  }

  listRepositories(): RepositorySummaryRow[] {
    return this.repositoriesStmt.all() as RepositorySummaryRow[];
  }
}
