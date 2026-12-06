import { describe, expect, it } from 'vitest';
import { compareCounts, compareDistributions, compareRates } from '../src/metrics/compare.js';
import { computeMetrics, computeTrends } from '../src/metrics/compute.js';
import { pullRequestFacts, sizeBucket } from '../src/metrics/pull-requests.js';
import { distribution, quantile, rate, round } from '../src/metrics/stats.js';
import type { PullRequest } from '../src/metrics/types.js';
import {
  DAY_MS,
  dayStart,
  inWindow,
  periodOf,
  previousPeriod,
  resolvePeriod,
  weeklyBuckets,
} from '../src/metrics/window.js';

// Mocked: pure functions only.

const LIMITS = { defaultDays: 28, maxDays: 180 };
const NOW = new Date('2026-12-06T15:30:00.000Z');

describe('quantile (type 7)', () => {
  it('handles n = 0, 1 and 2', () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([7], 0.5)).toBe(7);
    expect(quantile([7], 0.9)).toBe(7);
    expect(quantile([1, 3], 0.5)).toBe(2);
    expect(quantile([1, 3], 0.9)).toBeCloseTo(2.8, 10);
  });

  it('handles odd and even n', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.75)).toBe(3.25);
    expect(quantile([10, 20, 30, 40, 50], 0.9)).toBe(46);
  });

  it('sorts its input and reports n', () => {
    expect(distribution([5, 1, 3], ['p50'])).toEqual({ p50: 3, n: 3 });
    expect(distribution([], ['p50', 'p90'])).toEqual({ p50: null, p90: null, n: 0 });
  });
});

describe('rounding and comparisons', () => {
  it('rounds half away from zero, symmetrically, without -0', () => {
    expect(round(1.005, 2)).toBe(1.01);
    expect(round(-32.55, 1)).toBe(-32.6);
    expect(round(-0.04, 1)).toBe(0);
    expect(Object.is(round(-0.04, 1), -0)).toBe(false);
  });

  it('gives deltaPct only when the previous value is positive', () => {
    expect(compareCounts(3, 0).deltaPct).toBeNull();
    expect(compareCounts(0, 4).deltaPct).toBe(-100);
    expect(compareCounts(-1, -2).deltaPct).toBeNull();
  });

  it('flags low samples and keeps nulls for empty sides', () => {
    const empty = distribution([], ['p50']);
    const five = distribution([1, 2, 3, 4, 5], ['p50']);
    expect(compareDistributions(['p50'], five, five).lowSample).toBe(false);
    expect(compareDistributions(['p50'], five, empty)).toEqual({
      current: { p50: 3, n: 5 },
      previous: { p50: null, n: 0 },
      delta: { p50: null },
      deltaPct: { p50: null },
      lowSample: true,
    });
    expect(compareRates(rate(0, 0), rate(1, 2))).toMatchObject({
      current: { value: null, n: 0 },
      delta: null,
      deltaPct: null,
    });
  });
});

describe('windows', () => {
  const w = periodOf(dayStart('2026-11-08'), 7).window;

  it('is half-open: start is in, end is out', () => {
    expect(inWindow(w.start, w)).toBe(true);
    expect(inWindow(w.end - 1, w)).toBe(true);
    expect(inWindow(w.end, w)).toBe(false);
    expect(inWindow(w.start - 1, w)).toBe(false);
    expect(inWindow(null, w)).toBe(false);
  });

  it('makes the previous period adjacent and equally long', () => {
    const current = periodOf(dayStart('2026-11-08'), 7);
    const previous = previousPeriod(current);
    expect(previous).toMatchObject({ from: '2026-11-01', to: '2026-11-07', days: 7 });
    expect(previous.window.end).toBe(current.window.start);
  });

  it('splits a period into weekly buckets with a short last bucket', () => {
    const buckets = weeklyBuckets(periodOf(dayStart('2026-11-01'), 15));
    expect(buckets.map((b) => [b.from, b.to, b.days])).toEqual([
      ['2026-11-01', '2026-11-07', 7],
      ['2026-11-08', '2026-11-14', 7],
      ['2026-11-15', '2026-11-15', 1],
    ]);
  });
});

describe('resolvePeriod', () => {
  it('defaults to the 28 days ending yesterday (UTC)', () => {
    const result = resolvePeriod({}, NOW, LIMITS);
    expect(result).toMatchObject({
      ok: true,
      partial: false,
      period: { from: '2026-11-08', to: '2026-12-05', days: 28 },
    });
  });

  it('defaults `from` relative to an explicit `to`', () => {
    expect(resolvePeriod({ to: '2026-11-30' }, NOW, LIMITS)).toMatchObject({
      period: { from: '2026-11-03', to: '2026-11-30' },
    });
  });

  it('accepts a single day and flags a period that includes today as partial', () => {
    expect(resolvePeriod({ from: '2026-12-01', to: '2026-12-01' }, NOW, LIMITS)).toMatchObject({
      ok: true,
      partial: false,
      period: { days: 1 },
    });
    expect(resolvePeriod({ from: '2026-12-01', to: '2026-12-06' }, NOW, LIMITS)).toMatchObject({
      ok: true,
      partial: true,
    });
  });

  it('rejects future end dates, reversed ranges and ranges over the limit', () => {
    expect(resolvePeriod({ to: '2026-12-07' }, NOW, LIMITS)).toMatchObject({ ok: false });
    expect(resolvePeriod({ from: '2026-11-10', to: '2026-11-09' }, NOW, LIMITS)).toMatchObject({
      ok: false,
    });
    expect(resolvePeriod({ from: '2026-06-01', to: '2026-11-27' }, NOW, LIMITS)).toMatchObject({
      ok: true,
      period: { days: 180 },
    });
    expect(resolvePeriod({ from: '2026-05-31', to: '2026-11-27' }, NOW, LIMITS)).toMatchObject({
      ok: false,
    });
  });
});

const basePr = (overrides: Partial<PullRequest>): PullRequest => ({
  number: 1,
  author: 'alice',
  authorIsBot: false,
  createdAt: dayStart('2026-11-08'),
  closedAt: null,
  mergedAt: null,
  sizeLines: null,
  reviews: [],
  comments: [],
  commentsSynced: true,
  ...overrides,
});

describe('edge cases', () => {
  const current = periodOf(dayStart('2026-11-08'), 7);
  const previous = previousPeriod(current);

  it('returns zeros and nulls for an empty dataset without throwing', () => {
    const empty = { pullRequests: [], reviews: [], issues: [] };
    const metrics = computeMetrics(empty, current.window, previous.window);
    expect(metrics.pullRequests.prsMerged).toEqual({
      current: 0,
      previous: 0,
      delta: 0,
      deltaPct: null,
    });
    expect(metrics.pullRequests.cycleTimeHours.current).toEqual({
      p50: null,
      p75: null,
      p90: null,
      n: 0,
    });
    expect(metrics.pullRequests.mergedByFeedback.current.reviewed).toEqual({
      count: 0,
      share: null,
    });
    expect(metrics.reviews.topReviewerShare.current).toEqual({ value: null, n: 0 });
    expect(metrics.issues.issueTimeToCloseHours.current).toEqual({ p50: null, n: 0 });
    expect(computeTrends(empty, current)[0]?.cycleTimeHours).toEqual({ p50: null, n: 0 });
  });

  it('counts a PR created before the window and merged in it, with its full cycle time', () => {
    const merged = current.window.start + 2 * DAY_MS;
    const facts = pullRequestFacts(
      [
        basePr({
          createdAt: current.window.start - 10 * DAY_MS,
          mergedAt: merged,
          closedAt: merged,
        }),
      ],
      current.window,
    );
    expect(facts.opened).toBe(0);
    expect(facts.merged).toBe(1);
    expect(facts.cycleTimeHours).toEqual([12 * 24]);
  });

  it('excludes a negative cycle time and counts it, but still counts the merge', () => {
    const merged = current.window.start + DAY_MS;
    const facts = pullRequestFacts(
      [basePr({ createdAt: merged + 3_600_000, mergedAt: merged, closedAt: merged })],
      current.window,
    );
    expect(facts.merged).toBe(1);
    expect(facts.cycleTimeHours).toEqual([]);
    expect(facts.negativeDurations).toEqual({ cycleTimeHours: 1 });
  });

  it('reports merged PRs with unsynced comments as unknown instead of guessing', () => {
    const merged = current.window.start + DAY_MS;
    const facts = pullRequestFacts(
      [basePr({ mergedAt: merged, closedAt: merged, commentsSynced: false })],
      current.window,
    );
    expect(facts.feedbackUnknown).toBe(1);
    expect(facts.feedbackCounts).toEqual({ reviewed: 0, commentedOnly: 0, noHumanFeedback: 0 });
  });

  it('uses inclusive upper bounds for size buckets', () => {
    expect([0, 10, 11, 100, 101, 500, 501, 1000, 1001].map(sizeBucket)).toEqual([
      'XS',
      'XS',
      'S',
      'S',
      'M',
      'M',
      'L',
      'L',
      'XL',
    ]);
  });
});
