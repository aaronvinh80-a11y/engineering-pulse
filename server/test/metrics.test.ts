import { describe, expect, it } from 'vitest';
import {
  applyBotFilter,
  computeLeaderboards,
  computeMetrics,
  computeTrends,
  countBotRecords,
} from '../src/metrics/compute.js';
import { dayStart, periodOf } from '../src/metrics/window.js';
import { dataset } from './fixtures/metrics-fixture.js';

// Mocked: every expected value comes from fixtures/metrics-worksheet.md (hand-calculated).

const W = periodOf(dayStart('2026-11-08'), 7);
const P = periodOf(dayStart('2026-11-01'), 7);

const humans = applyBotFilter(dataset, false);
const metrics = computeMetrics(humans, W.window, P.window);
const { pullRequests: prs, reviews, issues } = metrics;

describe('worksheet: pull request flow', () => {
  it('counts opened, merged and closed-unmerged PRs with half-open windows', () => {
    expect(prs.prsOpened).toEqual({ current: 7, previous: 3, delta: 4, deltaPct: 133.3 });
    expect(prs.prsMerged).toEqual({ current: 5, previous: 2, delta: 3, deltaPct: 150 });
    expect(prs.prsClosedUnmerged).toEqual({ current: 1, previous: 0, delta: 1, deltaPct: null });
  });

  it('computes cycle time percentiles', () => {
    expect(prs.cycleTimeHours).toEqual({
      current: { p50: 24, p75: 36, p90: 115.2, n: 5 },
      previous: { p50: 24, p75: 24, p90: 24, n: 2 },
      delta: { p50: 0, p75: 12, p90: 91.2 },
      deltaPct: { p50: 0, p75: 50, p90: 380 },
      lowSample: true,
    });
  });

  it('splits merged PRs into feedback groups', () => {
    expect(prs.mergedByFeedback).toEqual({
      current: {
        reviewed: { count: 3, share: 0.6 },
        commentedOnly: { count: 1, share: 0.2 },
        noHumanFeedback: { count: 1, share: 0.2 },
        unknown: 0,
      },
      previous: {
        reviewed: { count: 1, share: 0.5 },
        commentedOnly: { count: 0, share: 0 },
        noHumanFeedback: { count: 1, share: 0.5 },
        unknown: 0,
      },
    });
    expect(prs.cycleTimeByFeedback.reviewed).toMatchObject({
      current: { p50: 36, n: 3 },
      previous: { p50: 24, n: 1 },
      delta: { p50: 12 },
      deltaPct: { p50: 50 },
    });
    expect(prs.cycleTimeByFeedback.commentedOnly).toMatchObject({
      current: { p50: 4, n: 1 },
      previous: { p50: null, n: 0 },
      delta: { p50: null },
      deltaPct: { p50: null },
    });
    expect(prs.cycleTimeByFeedback.noHumanFeedback).toMatchObject({
      current: { p50: 2, n: 1 },
      previous: { p50: 24, n: 1 },
      delta: { p50: -22 },
      deltaPct: { p50: -91.7 },
    });
  });

  it('times reviews of reviewed merged PRs and excludes negative durations', () => {
    expect(prs.timeToFirstReviewHours).toEqual({
      current: { p50: 27, p90: 43.8, n: 2 },
      previous: { p50: 12, p90: 12, n: 1 },
      delta: { p50: 15, p90: 31.8 },
      deltaPct: { p50: 125, p90: 265 },
      lowSample: true,
    });
    expect(prs.reviewToMergeHours).toEqual({
      current: { p50: 30, p90: 102, n: 3 },
      previous: { p50: 12, p90: 12, n: 1 },
      delta: { p50: 18, p90: 90 },
      deltaPct: { p50: 150, p90: 750 },
      lowSample: true,
    });
    expect(metrics.anomalies).toEqual({
      current: { negativeDurations: { timeToFirstReviewHours: 1 }, sizeUnknown: 1 },
      previous: { negativeDurations: {}, sizeUnknown: 0 },
    });
  });

  it('computes the changes-requested rate', () => {
    expect(prs.changesRequestedRate).toEqual({
      current: { value: 0.333, n: 3 },
      previous: { value: 0, n: 1 },
      delta: 0.333,
      deltaPct: null,
      lowSample: true,
    });
  });

  it('computes size and cycle time by size bucket, with inclusive bucket bounds', () => {
    expect(prs.prSizeLines).toMatchObject({
      current: { p50: 25, n: 4 },
      previous: { p50: 57.5, n: 2 },
      delta: { p50: -32.5 },
      deltaPct: { p50: -56.5 },
    });
    const p50s = Object.fromEntries(
      Object.entries(prs.cycleTimeBySize).map(([bucket, c]) => [
        bucket,
        [c.current.p50, c.current.n, c.previous.p50, c.previous.n],
      ]),
    );
    expect(p50s).toEqual({
      XS: [3, 2, null, 0],
      S: [36, 1, 24, 2],
      M: [null, 0, null, 0],
      L: [168, 1, null, 0],
      XL: [null, 0, null, 0],
    });
    expect(prs.cycleTimeBySize.S.delta.p50).toBe(12);
  });

  it('computes backlog and PRs awaiting a first review at each window end', () => {
    expect(prs.openPrBacklog).toEqual({ current: 3, previous: 2, delta: 1, deltaPct: 50 });
    expect(prs.openPrBacklogOlderThan7Days).toEqual({
      current: 1,
      previous: 1,
      delta: 0,
      deltaPct: 0,
    });
    expect(prs.awaitingFirstReview).toEqual({ current: 1, previous: 1, delta: 0, deltaPct: 0 });
    expect(prs.awaitingFirstReviewAgeHours).toMatchObject({
      current: { p50: 48, n: 1 },
      previous: { p50: 456, n: 1 },
      delta: { p50: -408 },
      deltaPct: { p50: -89.5 },
    });
  });
});

describe('worksheet: reviews and issues', () => {
  it('counts review activity without self-reviews and bots', () => {
    expect(reviews.reviewsSubmitted).toEqual({ current: 6, previous: 3, delta: 3, deltaPct: 100 });
    expect(reviews.prsReviewed).toEqual({ current: 6, previous: 3, delta: 3, deltaPct: 100 });
    expect(reviews.activeReviewers).toEqual({ current: 4, previous: 3, delta: 1, deltaPct: 33.3 });
    expect(reviews.topReviewerShare).toEqual({
      current: { value: 0.333, n: 6 },
      previous: { value: 0.333, n: 3 },
      delta: 0,
      deltaPct: 0,
      lowSample: true,
    });
    expect(reviews.top2ReviewerShare).toMatchObject({
      current: { value: 0.667 },
      previous: { value: 0.667 },
      delta: 0,
    });
  });

  it('computes issue flow, time to close and backlog', () => {
    expect(issues.issuesOpened).toEqual({ current: 2, previous: 2, delta: 0, deltaPct: 0 });
    expect(issues.issuesClosed).toEqual({ current: 2, previous: 1, delta: 1, deltaPct: 100 });
    expect(issues.issueNetFlow).toEqual({ current: 0, previous: 1, delta: -1, deltaPct: -100 });
    expect(issues.issueTimeToCloseHours).toMatchObject({
      current: { p50: 90, n: 2 },
      previous: { p50: 48, n: 1 },
      delta: { p50: 42 },
      deltaPct: { p50: 87.5 },
    });
    expect(issues.openIssueBacklog).toEqual({ current: 2, previous: 2, delta: 0, deltaPct: 0 });
  });
});

describe('worksheet: bots', () => {
  it('counts the bot records left out of the current window', () => {
    expect(countBotRecords(dataset, W.window)).toBe(3);
  });

  it('includes bots when asked, but never as a first review', () => {
    const all = computeMetrics(applyBotFilter(dataset, true), W.window, P.window);
    expect(all.pullRequests.prsOpened.current).toBe(8);
    expect(all.pullRequests.prsMerged.current).toBe(6);
    expect(all.pullRequests.mergedByFeedback.current.reviewed.count).toBe(4);
    expect(all.reviews.reviewsSubmitted.current).toBe(7);
    expect(all.pullRequests.awaitingFirstReview.current).toBe(1);
    expect(all.issues.issuesOpened.current).toBe(3);
    expect(all.issues.issuesClosed.current).toBe(3);
  });
});

describe('worksheet: leaderboards and trends', () => {
  it('ranks authors and reviewers, breaking ties by login', () => {
    const boards = computeLeaderboards(humans, W.window, 10);
    expect(boards.topAuthors.map((a) => [a.login, a.prsMerged])).toEqual([
      ['alice', 1],
      ['bob', 1],
      ['carol', 1],
      ['dave', 1],
      ['erin', 1],
    ]);
    expect(boards.topReviewers).toEqual([
      { login: 'alice', reviews: 2, approvals: 2, changesRequested: 0, prsReviewed: 2 },
      { login: 'bob', reviews: 2, approvals: 1, changesRequested: 0, prsReviewed: 2 },
      { login: 'carol', reviews: 1, approvals: 1, changesRequested: 0, prsReviewed: 1 },
      { login: 'erin', reviews: 1, approvals: 1, changesRequested: 0, prsReviewed: 1 },
    ]);
    const limited = computeLeaderboards(humans, W.window, 2);
    expect(limited.topAuthors.map((a) => a.login)).toEqual(['alice', 'bob']);
    expect(limited.topReviewers.map((r) => r.login)).toEqual(['alice', 'bob']);
  });

  it('builds weekly buckets aligned to the period start, with a partial last bucket', () => {
    const buckets = computeTrends(humans, periodOf(dayStart('2026-11-01'), 10));
    expect(buckets).toEqual([
      {
        from: '2026-11-01',
        to: '2026-11-07',
        days: 7,
        partial: false,
        prsOpened: 3,
        prsMerged: 2,
        cycleTimeHours: { p50: 24, n: 2 },
        timeToFirstReviewHours: { p50: 12, n: 1 },
        reviewsSubmitted: 3,
      },
      {
        from: '2026-11-08',
        to: '2026-11-10',
        days: 3,
        partial: true,
        prsOpened: 3,
        prsMerged: 3,
        cycleTimeHours: { p50: 36, n: 3 },
        timeToFirstReviewHours: { p50: 27, n: 2 },
        reviewsSubmitted: 4,
      },
    ]);
  });
});
