import {
  type FeedbackGroups,
  type LeaderboardsData,
  type MetricsData,
  SIZE_BUCKETS,
  type SizeBucket,
  type TrendBucket,
} from '@engineering-pulse/shared';
import { compareCounts, compareDistributions, compareRates } from './compare.js';
import { issueFacts } from './issues.js';
import {
  type FeedbackGroup,
  pullRequestFacts,
  type PullRequestWindowFacts,
} from './pull-requests.js';
import { compareLogins, reviewFacts, topCount } from './reviews.js';
import { distribution, rate, roundOrNull } from './stats.js';
import type { Dataset } from './types.js';
import { inWindow, type Period, weeklyBuckets, type Window } from './window.js';

/** Removes bot-authored PRs and issues and bot reviews, unless bots are included. */
export function applyBotFilter(dataset: Dataset, includeBots: boolean): Dataset {
  if (includeBots) return dataset;
  return {
    pullRequests: dataset.pullRequests.filter((pr) => !pr.authorIsBot),
    reviews: dataset.reviews.filter((review) => !review.reviewerIsBot),
    issues: dataset.issues.filter((issue) => !issue.authorIsBot),
  };
}

const activeIn = (item: { createdAt: number; closedAt: number | null }, window: Window): boolean =>
  inWindow(item.createdAt, window) ||
  inWindow(item.closedAt, window) ||
  (item.createdAt < window.end && (item.closedAt === null || item.closedAt >= window.end));

/**
 * Bot records that the filter leaves out of `window`'s figures: bot-authored PRs and issues
 * created, closed or merged in it or open at its end, and bot reviews submitted in it.
 */
export function countBotRecords(dataset: Dataset, window: Window): number {
  return (
    dataset.pullRequests.filter((pr) => pr.authorIsBot && activeIn(pr, window)).length +
    dataset.reviews.filter((review) => review.reviewerIsBot && inWindow(review.submittedAt, window))
      .length +
    dataset.issues.filter((issue) => issue.authorIsBot && activeIn(issue, window)).length
  );
}

const FEEDBACK_GROUPS: readonly FeedbackGroup[] = ['reviewed', 'commentedOnly', 'noHumanFeedback'];

function feedbackGroups(facts: PullRequestWindowFacts): FeedbackGroups {
  const classified = FEEDBACK_GROUPS.reduce((sum, group) => sum + facts.feedbackCounts[group], 0);
  const group = (name: FeedbackGroup) => ({
    count: facts.feedbackCounts[name],
    share: roundOrNull(rate(facts.feedbackCounts[name], classified).value, 3),
  });
  return {
    reviewed: group('reviewed'),
    commentedOnly: group('commentedOnly'),
    noHumanFeedback: group('noHumanFeedback'),
    unknown: facts.feedbackUnknown,
  };
}

const P50 = ['p50'] as const;
const P50_P90 = ['p50', 'p90'] as const;
const P50_P75_P90 = ['p50', 'p75', 'p90'] as const;

/**
 * Every metric of PLAN.md §4 for `current` compared with `previous`. `dataset` must already be
 * bot-filtered and must hold every record either window needs.
 */
export function computeMetrics(dataset: Dataset, current: Window, previous: Window): MetricsData {
  const prCur = pullRequestFacts(dataset.pullRequests, current);
  const prPrev = pullRequestFacts(dataset.pullRequests, previous);
  const revCur = reviewFacts(dataset.reviews, current);
  const revPrev = reviewFacts(dataset.reviews, previous);
  const issCur = issueFacts(dataset.issues, current);
  const issPrev = issueFacts(dataset.issues, previous);

  const dist = <K extends 'p50' | 'p75' | 'p90'>(
    keys: readonly K[],
    select: (facts: PullRequestWindowFacts) => readonly number[],
  ) =>
    compareDistributions(
      keys,
      distribution(select(prCur), keys),
      distribution(select(prPrev), keys),
    );

  const bySize = (bucket: SizeBucket) => dist(P50, (facts) => facts.cycleTimeBySize[bucket]);
  const byFeedback = (group: FeedbackGroup) =>
    dist(P50, (facts) => facts.cycleTimeByFeedback[group]);
  const share = (k: number) =>
    compareRates(
      rate(topCount(revCur, k), revCur.reviewsSubmitted),
      rate(topCount(revPrev, k), revPrev.reviewsSubmitted),
    );
  const anomalies = (facts: PullRequestWindowFacts, negativeTimeToClose: number) => ({
    negativeDurations: {
      ...facts.negativeDurations,
      ...(negativeTimeToClose > 0 ? { issueTimeToCloseHours: negativeTimeToClose } : {}),
    },
    sizeUnknown: facts.sizeUnknown,
  });

  return {
    pullRequests: {
      prsOpened: compareCounts(prCur.opened, prPrev.opened),
      prsMerged: compareCounts(prCur.merged, prPrev.merged),
      prsClosedUnmerged: compareCounts(prCur.closedUnmerged, prPrev.closedUnmerged),
      cycleTimeHours: dist(P50_P75_P90, (facts) => facts.cycleTimeHours),
      mergedByFeedback: { current: feedbackGroups(prCur), previous: feedbackGroups(prPrev) },
      cycleTimeByFeedback: {
        reviewed: byFeedback('reviewed'),
        commentedOnly: byFeedback('commentedOnly'),
        noHumanFeedback: byFeedback('noHumanFeedback'),
      },
      timeToFirstReviewHours: dist(P50_P90, (facts) => facts.timeToFirstReviewHours),
      reviewToMergeHours: dist(P50_P90, (facts) => facts.reviewToMergeHours),
      changesRequestedRate: compareRates(
        rate(prCur.changesRequested, prCur.reviewedMerged),
        rate(prPrev.changesRequested, prPrev.reviewedMerged),
      ),
      prSizeLines: dist(P50, (facts) => facts.sizeLines),
      cycleTimeBySize: Object.fromEntries(
        SIZE_BUCKETS.map((bucket) => [bucket, bySize(bucket)]),
      ) as MetricsData['pullRequests']['cycleTimeBySize'],
      openPrBacklog: compareCounts(prCur.backlog, prPrev.backlog),
      openPrBacklogOlderThan7Days: compareCounts(
        prCur.backlogOlderThan7Days,
        prPrev.backlogOlderThan7Days,
      ),
      awaitingFirstReview: compareCounts(
        prCur.awaitingFirstReviewAgeHours.length,
        prPrev.awaitingFirstReviewAgeHours.length,
      ),
      awaitingFirstReviewAgeHours: dist(P50, (facts) => facts.awaitingFirstReviewAgeHours),
    },
    reviews: {
      reviewsSubmitted: compareCounts(revCur.reviewsSubmitted, revPrev.reviewsSubmitted),
      prsReviewed: compareCounts(revCur.prsReviewed, revPrev.prsReviewed),
      activeReviewers: compareCounts(revCur.reviewers.length, revPrev.reviewers.length),
      topReviewerShare: share(1),
      top2ReviewerShare: share(2),
    },
    issues: {
      issuesOpened: compareCounts(issCur.opened, issPrev.opened),
      issuesClosed: compareCounts(issCur.closed, issPrev.closed),
      issueNetFlow: compareCounts(issCur.opened - issCur.closed, issPrev.opened - issPrev.closed),
      issueTimeToCloseHours: compareDistributions(
        P50,
        distribution(issCur.timeToCloseHours, P50),
        distribution(issPrev.timeToCloseHours, P50),
      ),
      openIssueBacklog: compareCounts(issCur.backlog, issPrev.backlog),
    },
    anomalies: {
      current: anomalies(prCur, issCur.negativeTimeToClose),
      previous: anomalies(prPrev, issPrev.negativeTimeToClose),
    },
  };
}

/** Top authors (merged PRs) and reviewers (qualifying reviews) in `window`; ties by login. */
export function computeLeaderboards(
  dataset: Dataset,
  window: Window,
  limit: number,
): LeaderboardsData {
  const merged = new Map<string, number>();
  for (const pr of dataset.pullRequests) {
    if (inWindow(pr.mergedAt, window)) merged.set(pr.author, (merged.get(pr.author) ?? 0) + 1);
  }
  const topAuthors = [...merged]
    .map(([login, prsMerged]) => ({ login, prsMerged }))
    .sort((a, b) => b.prsMerged - a.prsMerged || compareLogins(a.login, b.login))
    .slice(0, limit);
  const topReviewers = reviewFacts(dataset.reviews, window)
    .reviewers.slice(0, limit)
    .map((reviewer) => ({
      login: reviewer.login,
      reviews: reviewer.reviews,
      approvals: reviewer.approvals,
      changesRequested: reviewer.changesRequested,
      prsReviewed: reviewer.prs.size,
    }));
  return { topAuthors, topReviewers };
}

/** Weekly buckets over `period`, each computed with the same definitions as the summary. */
export function computeTrends(dataset: Dataset, period: Period): TrendBucket[] {
  return weeklyBuckets(period).map((bucket) => {
    const prs = pullRequestFacts(dataset.pullRequests, bucket.window);
    const cycle = distribution(prs.cycleTimeHours, P50);
    const firstReview = distribution(prs.timeToFirstReviewHours, P50);
    return {
      from: bucket.from,
      to: bucket.to,
      days: bucket.days,
      partial: bucket.days < 7,
      prsOpened: prs.opened,
      prsMerged: prs.merged,
      cycleTimeHours: { p50: roundOrNull(cycle.p50, 1), n: cycle.n },
      timeToFirstReviewHours: { p50: roundOrNull(firstReview.p50, 1), n: firstReview.n },
      reviewsSubmitted: reviewFacts(dataset.reviews, bucket.window).reviewsSubmitted,
    };
  });
}
