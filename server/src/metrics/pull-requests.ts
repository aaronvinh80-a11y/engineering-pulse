import type { SizeBucket } from '@engineering-pulse/shared';
import type { PrComment, PrReview, PullRequest } from './types.js';
import { DAY_MS, HOUR_MS, inWindow, type Window } from './window.js';

/**
 * A qualifying review: submitted by a human other than the PR author (PLAN.md §4). Bots never
 * qualify, even with `includeBots`: these metrics measure waiting for human review.
 */
export const isQualifyingReview = (review: PrReview, pr: PullRequest): boolean =>
  !review.reviewerIsBot && review.reviewer !== pr.author;

const isHumanFeedbackComment = (comment: PrComment, pr: PullRequest): boolean =>
  !comment.authorIsBot && comment.author !== pr.author;

export function sizeBucket(lines: number): SizeBucket {
  if (lines <= 10) return 'XS';
  if (lines <= 100) return 'S';
  if (lines <= 500) return 'M';
  if (lines <= 1000) return 'L';
  return 'XL';
}

export type FeedbackGroup = 'reviewed' | 'commentedOnly' | 'noHumanFeedback';

/** Raw, unrounded per-window values; `compute.ts` turns them into statistics. */
export interface PullRequestWindowFacts {
  opened: number;
  merged: number;
  closedUnmerged: number;
  /** Cycle time (hours) of each merged PR. */
  cycleTimeHours: number[];
  /** Cycle times grouped by the feedback a merged PR received before merging. */
  cycleTimeByFeedback: Record<FeedbackGroup, number[]>;
  /** Count per feedback group (includes PRs whose cycle time was negative). */
  feedbackCounts: Record<FeedbackGroup, number>;
  feedbackUnknown: number;
  timeToFirstReviewHours: number[];
  reviewToMergeHours: number[];
  /** Reviewed merged PRs, and how many of them had changes requested before merging. */
  reviewedMerged: number;
  changesRequested: number;
  sizeLines: number[];
  sizeUnknown: number;
  cycleTimeBySize: Record<SizeBucket, number[]>;
  backlog: number;
  backlogOlderThan7Days: number;
  awaitingFirstReviewAgeHours: number[];
  negativeDurations: Record<string, number>;
}

const hours = (ms: number): number => ms / HOUR_MS;

/** Computes PLAN.md §4 "Pull request flow" for one window. Pure; `prs` are pre-filtered. */
export function pullRequestFacts(
  prs: readonly PullRequest[],
  window: Window,
): PullRequestWindowFacts {
  const facts: PullRequestWindowFacts = {
    opened: 0,
    merged: 0,
    closedUnmerged: 0,
    cycleTimeHours: [],
    cycleTimeByFeedback: { reviewed: [], commentedOnly: [], noHumanFeedback: [] },
    feedbackCounts: { reviewed: 0, commentedOnly: 0, noHumanFeedback: 0 },
    feedbackUnknown: 0,
    timeToFirstReviewHours: [],
    reviewToMergeHours: [],
    reviewedMerged: 0,
    changesRequested: 0,
    sizeLines: [],
    sizeUnknown: 0,
    cycleTimeBySize: { XS: [], S: [], M: [], L: [], XL: [] },
    backlog: 0,
    backlogOlderThan7Days: 0,
    awaitingFirstReviewAgeHours: [],
    negativeDurations: {},
  };
  const negative = (metric: string) => {
    facts.negativeDurations[metric] = (facts.negativeDurations[metric] ?? 0) + 1;
  };

  for (const pr of prs) {
    if (inWindow(pr.createdAt, window)) facts.opened += 1;
    if (pr.mergedAt === null && inWindow(pr.closedAt, window)) facts.closedUnmerged += 1;
    if (pr.mergedAt !== null && inWindow(pr.mergedAt, window)) {
      mergedFacts(pr, pr.mergedAt, facts, negative);
    }

    // Open at the window end: created before it and not closed before it.
    const openAtEnd =
      pr.createdAt < window.end && (pr.closedAt === null || pr.closedAt >= window.end);
    if (openAtEnd) {
      facts.backlog += 1;
      if (pr.createdAt < window.end - 7 * DAY_MS) facts.backlogOlderThan7Days += 1;
      const reviewedBeforeEnd = pr.reviews.some(
        (review) => isQualifyingReview(review, pr) && review.submittedAt < window.end,
      );
      if (!reviewedBeforeEnd)
        facts.awaitingFirstReviewAgeHours.push(hours(window.end - pr.createdAt));
    }
  }
  return facts;
}

function mergedFacts(
  pr: PullRequest,
  mergedAt: number,
  facts: PullRequestWindowFacts,
  negative: (metric: string) => void,
): void {
  facts.merged += 1;
  const cycle = hours(mergedAt - pr.createdAt);
  const cycleValid = cycle >= 0;
  if (cycleValid) facts.cycleTimeHours.push(cycle);
  else negative('cycleTimeHours');

  const reviewsBeforeMerge = pr.reviews.filter(
    (review) => isQualifyingReview(review, pr) && review.submittedAt < mergedAt,
  );
  let group: FeedbackGroup | 'unknown';
  if (reviewsBeforeMerge.length > 0) {
    group = 'reviewed';
    facts.reviewedMerged += 1;
    if (reviewsBeforeMerge.some((review) => review.state === 'CHANGES_REQUESTED')) {
      facts.changesRequested += 1;
    }
    const firstReviewAt = Math.min(...reviewsBeforeMerge.map((review) => review.submittedAt));
    const toFirstReview = hours(firstReviewAt - pr.createdAt);
    if (toFirstReview >= 0) facts.timeToFirstReviewHours.push(toFirstReview);
    else negative('timeToFirstReviewHours');
    // Never negative: the first review is before the merge by construction.
    facts.reviewToMergeHours.push(hours(mergedAt - firstReviewAt));
  } else if (
    pr.comments.some(
      (comment) => isHumanFeedbackComment(comment, pr) && comment.createdAt < mergedAt,
    )
  ) {
    group = 'commentedOnly';
  } else if (pr.commentsSynced) {
    group = 'noHumanFeedback';
  } else {
    // Comments were never fetched, so "commented only" cannot be told from "no feedback".
    group = 'unknown';
  }
  if (group === 'unknown') {
    facts.feedbackUnknown += 1;
  } else {
    facts.feedbackCounts[group] += 1;
    if (cycleValid) facts.cycleTimeByFeedback[group].push(cycle);
  }
  sizeFacts(pr, cycleValid ? cycle : null, facts);
}

function sizeFacts(pr: PullRequest, cycle: number | null, facts: PullRequestWindowFacts): void {
  if (pr.sizeLines === null) {
    facts.sizeUnknown += 1;
    return;
  }
  facts.sizeLines.push(pr.sizeLines);
  if (cycle !== null) facts.cycleTimeBySize[sizeBucket(pr.sizeLines)].push(cycle);
}
