import type {
  AnalyticsMeta,
  CountComparison,
  MetricsData,
  RateComparison,
} from '@engineering-pulse/shared';
import { isQualifyingReview } from '../metrics/pull-requests.js';
import { round } from '../metrics/stats.js';
import type { Dataset } from '../metrics/types.js';
import { HOUR_MS, inWindow, type Window } from '../metrics/window.js';

/** Bump when a fact's meaning, unit or id changes (PLAN.md §7.8). */
export const FACTS_VERSION = '1';

export type FactUnit = 'count' | 'hours' | 'percent' | 'percentagePoints' | 'lines';

const PRECISION: Readonly<Record<FactUnit, number>> = {
  count: 0,
  hours: 1,
  percent: 1,
  percentagePoints: 1,
  lines: 1,
};

/** One server-computed number. The model may cite it but never compute or restate it. */
export interface Fact {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly unit: FactUnit;
  /** Sample size behind the value, for statistics. */
  readonly n?: number;
  /** Either period of the comparison has fewer than 5 values. */
  readonly lowSample?: boolean;
}

export interface FactSheet {
  readonly factsVersion: string;
  readonly context: {
    readonly period: { readonly from: string; readonly to: string; readonly days: number };
    readonly previousPeriod: { readonly from: string; readonly to: string };
    readonly coverageComplete: boolean;
    readonly periodPartial: boolean;
    readonly includeBots: boolean;
  };
  readonly facts: readonly Fact[];
  /** PR numbers the model may reference with `{{pr:n}}`; their numbers are in `facts`. */
  readonly pullRequests: readonly number[];
}

export const precisionOf = (unit: FactUnit): number => PRECISION[unit];

class FactBuilder {
  readonly facts: Fact[] = [];

  add(fact: Omit<Fact, 'value'> & { value: number | null }): void {
    if (fact.value === null) return; // absent values are left out, never invented
    this.facts.push({ ...fact, value: round(fact.value, PRECISION[fact.unit]) });
  }

  count(id: string, label: string, comparison: CountComparison): void {
    this.add({
      id: `${id}.current`,
      label: `${label} (current period)`,
      value: comparison.current,
      unit: 'count',
    });
    this.add({
      id: `${id}.previous`,
      label: `${label} (previous period)`,
      value: comparison.previous,
      unit: 'count',
    });
    this.add({
      id: `${id}.delta`,
      label: `${label}: change`,
      value: comparison.delta,
      unit: 'count',
    });
    this.add({
      id: `${id}.deltaPct`,
      label: `${label}: relative change`,
      value: comparison.deltaPct,
      unit: 'percent',
    });
  }

  distribution<K extends string>(
    id: string,
    label: string,
    unit: 'hours' | 'lines',
    keys: readonly K[],
    comparison: {
      current: Record<K, number | null> & { n: number };
      previous: Record<K, number | null> & { n: number };
      delta: Record<K, number | null>;
      deltaPct: Record<K, number | null>;
      lowSample: boolean;
    },
  ): void {
    const { lowSample } = comparison;
    for (const key of keys) {
      const base = `${id}.${key}`;
      const what = `${label}, ${key}`;
      this.add({
        id: `${base}.current`,
        label: `${what} (current period)`,
        value: comparison.current[key],
        unit,
        n: comparison.current.n,
        lowSample,
      });
      this.add({
        id: `${base}.previous`,
        label: `${what} (previous period)`,
        value: comparison.previous[key],
        unit,
        n: comparison.previous.n,
        lowSample,
      });
      this.add({
        id: `${base}.delta`,
        label: `${what}: change`,
        value: comparison.delta[key],
        unit,
        lowSample,
      });
      this.add({
        id: `${base}.deltaPct`,
        label: `${what}: relative change`,
        value: comparison.deltaPct[key],
        unit: 'percent',
        lowSample,
      });
    }
  }

  /** Rates and shares are stated as percentages; their change in percentage points. */
  rate(id: string, label: string, comparison: RateComparison): void {
    const pct = (value: number | null) => (value === null ? null : value * 100);
    const { lowSample } = comparison;
    this.add({
      id: `${id}.current`,
      label: `${label} (current period)`,
      value: pct(comparison.current.value),
      unit: 'percent',
      n: comparison.current.n,
      lowSample,
    });
    this.add({
      id: `${id}.previous`,
      label: `${label} (previous period)`,
      value: pct(comparison.previous.value),
      unit: 'percent',
      n: comparison.previous.n,
      lowSample,
    });
    this.add({
      id: `${id}.delta`,
      label: `${label}: change`,
      value: pct(comparison.delta),
      unit: 'percentagePoints',
      lowSample,
    });
    this.add({
      id: `${id}.deltaPct`,
      label: `${label}: relative change`,
      value: comparison.deltaPct,
      unit: 'percent',
      lowSample,
    });
  }
}

const NOTABLE_PER_KIND = 3;

/** The few PRs worth naming: slowest and largest merged, and longest waiting for review. */
function notablePullRequests(dataset: Dataset, window: Window, builder: FactBuilder): number[] {
  const merged = dataset.pullRequests.filter(
    (pr) => pr.mergedAt !== null && inWindow(pr.mergedAt, window) && pr.mergedAt >= pr.createdAt,
  );
  const top = <T>(items: T[], score: (item: T) => number) =>
    [...items].sort((a, b) => score(b) - score(a)).slice(0, NOTABLE_PER_KIND);

  const numbers = new Set<number>();
  for (const pr of top(merged, (p) => (p.mergedAt ?? 0) - p.createdAt)) {
    numbers.add(pr.number);
    builder.add({
      id: `prs.${pr.number}.cycleTimeHours`,
      label: `PR ${pr.number}: cycle time (merged in the current period)`,
      value: ((pr.mergedAt ?? 0) - pr.createdAt) / HOUR_MS,
      unit: 'hours',
    });
  }
  const sized = merged.filter((pr) => pr.sizeLines !== null);
  for (const pr of top(sized, (p) => p.sizeLines ?? 0)) {
    numbers.add(pr.number);
    builder.add({
      id: `prs.${pr.number}.sizeLines`,
      label: `PR ${pr.number}: lines changed (merged in the current period)`,
      value: pr.sizeLines,
      unit: 'lines',
    });
  }
  const waiting = dataset.pullRequests.filter(
    (pr) =>
      pr.createdAt < window.end &&
      (pr.closedAt === null || pr.closedAt >= window.end) &&
      !pr.reviews.some((r) => isQualifyingReview(r, pr) && r.submittedAt < window.end),
  );
  for (const pr of top(waiting, (p) => window.end - p.createdAt)) {
    numbers.add(pr.number);
    builder.add({
      id: `prs.${pr.number}.waitingForFirstReviewHours`,
      label: `PR ${pr.number}: open and waiting for a first review at the period end`,
      value: (window.end - pr.createdAt) / HOUR_MS,
      unit: 'hours',
    });
  }
  return [...numbers].sort((a, b) => a - b);
}

const sumValues = (record: Readonly<Record<string, number>>) =>
  Object.values(record).reduce((sum, value) => sum + value, 0);

/**
 * Builds the fact sheet from deterministic metrics (PLAN.md §7.2). Only numbers, enum-like ids
 * and PR numbers go in: no titles, bodies, comments or logins (§7.3).
 */
export function buildFactSheet(
  meta: AnalyticsMeta,
  metrics: MetricsData,
  dataset: Dataset,
  window: Window,
): FactSheet {
  const b = new FactBuilder();
  const pr = metrics.pullRequests;
  const P50 = ['p50'] as const;
  const P50_P90 = ['p50', 'p90'] as const;

  b.count('pr.opened', 'PRs opened', pr.prsOpened);
  b.count('pr.merged', 'PRs merged', pr.prsMerged);
  b.count('pr.closedUnmerged', 'PRs closed without merging', pr.prsClosedUnmerged);
  b.distribution(
    'pr.cycleTimeHours',
    'Cycle time of merged PRs (created to merged)',
    'hours',
    P50_P90,
    pr.cycleTimeHours,
  );
  b.distribution(
    'pr.timeToFirstReviewHours',
    'Time to first review (reviewed merged PRs)',
    'hours',
    P50_P90,
    pr.timeToFirstReviewHours,
  );
  b.distribution(
    'pr.reviewToMergeHours',
    'First review to merge (reviewed merged PRs)',
    'hours',
    P50_P90,
    pr.reviewToMergeHours,
  );
  for (const group of ['reviewed', 'commentedOnly', 'noHumanFeedback'] as const) {
    const label = {
      reviewed: 'reviewed before merge',
      commentedOnly: 'commented on but not reviewed',
      noHumanFeedback: 'merged without human feedback',
    }[group];
    const { current, previous } = pr.mergedByFeedback;
    b.add({
      id: `pr.feedback.${group}.count.current`,
      label: `Merged PRs ${label} (current period)`,
      value: current[group].count,
      unit: 'count',
    });
    b.add({
      id: `pr.feedback.${group}.count.previous`,
      label: `Merged PRs ${label} (previous period)`,
      value: previous[group].count,
      unit: 'count',
    });
    b.add({
      id: `pr.feedback.${group}.share.current`,
      label: `Share of merged PRs ${label} (current period)`,
      value: current[group].share === null ? null : current[group].share * 100,
      unit: 'percent',
    });
    b.add({
      id: `pr.feedback.${group}.share.previous`,
      label: `Share of merged PRs ${label} (previous period)`,
      value: previous[group].share === null ? null : previous[group].share * 100,
      unit: 'percent',
    });
    b.distribution(
      `pr.cycleTimeByFeedback.${group}`,
      `Cycle time of merged PRs ${label}`,
      'hours',
      P50,
      pr.cycleTimeByFeedback[group],
    );
  }
  b.rate(
    'pr.changesRequestedRate',
    'Share of reviewed merged PRs with changes requested',
    pr.changesRequestedRate,
  );
  b.distribution('pr.sizeLines', 'Lines changed per merged PR', 'lines', P50, pr.prSizeLines);
  for (const bucket of ['XS', 'S', 'M', 'L', 'XL'] as const) {
    b.distribution(
      `pr.cycleTimeBySize.${bucket}`,
      `Cycle time of merged ${bucket} PRs`,
      'hours',
      P50,
      pr.cycleTimeBySize[bucket],
    );
  }
  b.count('pr.openBacklog', 'Open PRs at the period end', pr.openPrBacklog);
  b.count(
    'pr.openBacklogOlderThan7Days',
    'Open PRs older than 7 days at the period end',
    pr.openPrBacklogOlderThan7Days,
  );
  b.count(
    'pr.awaitingFirstReview',
    'Open PRs without a first review at the period end',
    pr.awaitingFirstReview,
  );
  b.distribution(
    'pr.awaitingFirstReviewAgeHours',
    'Age of open PRs without a first review',
    'hours',
    P50,
    pr.awaitingFirstReviewAgeHours,
  );

  const reviews = metrics.reviews;
  b.count('reviews.submitted', 'Reviews submitted', reviews.reviewsSubmitted);
  b.count('reviews.prsReviewed', 'PRs reviewed', reviews.prsReviewed);
  b.count('reviews.activeReviewers', 'Active reviewers', reviews.activeReviewers);
  b.rate(
    'reviews.topReviewerShare',
    'Share of reviews by the most active reviewer',
    reviews.topReviewerShare,
  );
  b.rate(
    'reviews.top2ReviewerShare',
    'Share of reviews by the two most active reviewers',
    reviews.top2ReviewerShare,
  );

  const issues = metrics.issues;
  b.count('issues.opened', 'Issues opened', issues.issuesOpened);
  b.count('issues.closed', 'Issues closed', issues.issuesClosed);
  b.count('issues.netFlow', 'Issues opened minus closed', issues.issueNetFlow);
  b.distribution(
    'issues.timeToCloseHours',
    'Time to close issues',
    'hours',
    P50,
    issues.issueTimeToCloseHours,
  );
  b.count('issues.openBacklog', 'Open issues at the period end', issues.openIssueBacklog);

  b.add({
    id: 'quality.excludedBotRecords',
    label: 'Bot records excluded from the current period',
    value: meta.excludedBotRecords,
    unit: 'count',
  });
  b.add({
    id: 'quality.negativeDurations.current',
    label: 'Durations excluded as negative (current period)',
    value: sumValues(metrics.anomalies.current.negativeDurations),
    unit: 'count',
  });
  b.add({
    id: 'quality.feedbackUnknown.current',
    label: 'Merged PRs whose feedback could not be classified (current period)',
    value: pr.mergedByFeedback.current.unknown,
    unit: 'count',
  });

  const pullRequests = notablePullRequests(dataset, window, b);
  const previous = meta.previousPeriod ?? meta.period;
  return {
    factsVersion: FACTS_VERSION,
    context: {
      period: { from: meta.period.from, to: meta.period.to, days: meta.period.days },
      previousPeriod: { from: previous.from, to: previous.to },
      coverageComplete: meta.coverage.complete,
      periodPartial: meta.period.partial,
      includeBots: meta.includeBots,
    },
    facts: b.facts,
    pullRequests,
  };
}
