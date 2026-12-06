import type { ReviewActivity } from './types.js';
import { inWindow, type Window } from './window.js';

/** Ascending by UTF-16 code units: deterministic, independent of the server's locale. */
export const compareLogins = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface ReviewerTotals {
  readonly login: string;
  reviews: number;
  approvals: number;
  changesRequested: number;
  readonly prs: Set<number>;
}

export interface ReviewWindowFacts {
  readonly reviewsSubmitted: number;
  readonly prsReviewed: number;
  /** Reviewers ordered by reviews submitted (descending), ties by login (ascending). */
  readonly reviewers: readonly ReviewerTotals[];
}

/**
 * PLAN.md §4 "Reviews" for one window: reviews submitted in it, on PRs in any state, excluding
 * self-reviews. Bot reviews are removed beforehand unless bots are included.
 */
export function reviewFacts(reviews: readonly ReviewActivity[], window: Window): ReviewWindowFacts {
  const byReviewer = new Map<string, ReviewerTotals>();
  const prs = new Set<number>();
  let submitted = 0;
  for (const review of reviews) {
    if (review.reviewer === review.prAuthor || !inWindow(review.submittedAt, window)) continue;
    submitted += 1;
    prs.add(review.prNumber);
    let totals = byReviewer.get(review.reviewer);
    if (totals === undefined) {
      totals = {
        login: review.reviewer,
        reviews: 0,
        approvals: 0,
        changesRequested: 0,
        prs: new Set(),
      };
      byReviewer.set(review.reviewer, totals);
    }
    totals.reviews += 1;
    if (review.state === 'APPROVED') totals.approvals += 1;
    if (review.state === 'CHANGES_REQUESTED') totals.changesRequested += 1;
    totals.prs.add(review.prNumber);
  }
  const reviewers = [...byReviewer.values()].sort(
    (a, b) => b.reviews - a.reviews || compareLogins(a.login, b.login),
  );
  return { reviewsSubmitted: submitted, prsReviewed: prs.size, reviewers };
}

/** Reviews submitted by the top `k` reviewers. */
export function topCount(facts: ReviewWindowFacts, k: number): number {
  return facts.reviewers.slice(0, k).reduce((sum, reviewer) => sum + reviewer.reviews, 0);
}
