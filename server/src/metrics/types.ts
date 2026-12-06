/**
 * Input to the metric functions: plain records with timestamps as epoch milliseconds.
 * Loaded from SQLite by `AnalyticsStore`; built by hand in tests.
 */

export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';

export interface PrReview {
  readonly reviewer: string;
  readonly reviewerIsBot: boolean;
  readonly state: ReviewState;
  readonly submittedAt: number;
}

export interface PrComment {
  readonly author: string;
  readonly authorIsBot: boolean;
  readonly createdAt: number;
}

export interface PullRequest {
  readonly number: number;
  readonly author: string;
  readonly authorIsBot: boolean;
  readonly createdAt: number;
  readonly closedAt: number | null;
  readonly mergedAt: number | null;
  /** `additions + deletions`; null when the size was never fetched. */
  readonly sizeLines: number | null;
  /** Every submitted review, including bots and the author's own. */
  readonly reviews: readonly PrReview[];
  /** Conversation comments; only fetched for merged PRs without a review before the merge. */
  readonly comments: readonly PrComment[];
  readonly commentsSynced: boolean;
}

/** One submitted review, with the PR author so self-reviews can be excluded. */
export interface ReviewActivity {
  readonly prNumber: number;
  readonly prAuthor: string;
  readonly reviewer: string;
  readonly reviewerIsBot: boolean;
  readonly state: ReviewState;
  readonly submittedAt: number;
}

export interface Issue {
  readonly number: number;
  readonly author: string;
  readonly authorIsBot: boolean;
  readonly createdAt: number;
  readonly closedAt: number | null;
}

export interface Dataset {
  readonly pullRequests: readonly PullRequest[];
  /** Reviews submitted in the loaded range, on any PR. */
  readonly reviews: readonly ReviewActivity[];
  readonly issues: readonly Issue[];
}
