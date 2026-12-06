/**
 * Synthetic eval cases (PLAN.md §9): datasets with a known shape, so the expected behaviour of
 * the insight is known before the model sees them. Deterministic: no randomness, no clock.
 * Used by the live eval (`npm run eval:llm`) and, for their datasets, by mocked tests.
 */
import type { AnalyticsMeta, MetricsData } from '@engineering-pulse/shared';
import { computeMetrics } from '../src/metrics/compute.js';
import type {
  Dataset,
  Issue,
  PrReview,
  PullRequest,
  ReviewActivity,
} from '../src/metrics/types.js';
import { dayStart, HOUR_MS, type Period, periodOf, previousPeriod } from '../src/metrics/window.js';
import { buildFactSheet, type FactSheet } from '../src/insights/facts.js';

/** Current period 2026-11-15..28; previous 2026-11-01..14. */
export const CURRENT: Period = periodOf(dayStart('2026-11-15'), 14);
export const PREVIOUS: Period = previousPeriod(CURRENT);

export interface PeriodShape {
  /** Merged PRs with a human review before the merge. */
  readonly reviewedMerged: number;
  /** Median-ish cycle time (created → merged) of those PRs, in hours. */
  readonly cycleTimeHours: number;
  /** Median-ish time to the first human review, in hours. */
  readonly firstReviewHours: number;
  readonly sizeLines: number;
  /** Reviewers in rotation; fewer reviewers means more concentration. */
  readonly reviewers: readonly string[];
  /** Merged PRs nobody reviewed or commented on. */
  readonly unreviewedMerged?: number;
  /** PRs still open at the end of the period without any review. */
  readonly openWaiting?: number;
  readonly issuesOpened?: number;
  readonly issuesClosed?: number;
}

/** Spread around the target so the median equals it and the p90 sits above it. */
const SPREAD = [0.6, 0.8, 1, 1.2, 1.6] as const;
const AUTHORS = ['ana', 'ben', 'cyd', 'dee', 'eli', 'fay'] as const;

const factor = (i: number): number => SPREAD[i % SPREAD.length] ?? 1;
const pick = <T>(list: readonly T[], i: number): T => {
  const item = list[i % list.length];
  if (item === undefined) throw new RangeError('empty list');
  return item;
};

function periodRecords(
  shape: PeriodShape,
  period: Period,
  firstNumber: number,
): { pullRequests: PullRequest[]; issues: Issue[] } {
  const { start, end } = period.window;
  const pullRequests: PullRequest[] = [];
  let number = firstNumber;

  const merged = shape.reviewedMerged + (shape.unreviewedMerged ?? 0);
  const spacing = (end - start) / (merged + 1);
  for (let i = 0; i < merged; i += 1) {
    const author = pick(AUTHORS, i);
    const mergedAt = Math.round(start + (i + 1) * spacing);
    const cycle = shape.cycleTimeHours * factor(i) * HOUR_MS;
    const createdAt = mergedAt - cycle;
    const reviews: PrReview[] = [];
    if (i < shape.reviewedMerged) {
      const reviewer = pick(shape.reviewers, i);
      const firstReview = Math.min(shape.firstReviewHours * factor(i + 2) * HOUR_MS, cycle * 0.8);
      const asks = i % 4 === 3; // every fourth PR needs a second round
      reviews.push({
        reviewer: reviewer === author ? pick(shape.reviewers, i + 1) : reviewer,
        reviewerIsBot: false,
        state: asks ? 'CHANGES_REQUESTED' : 'APPROVED',
        submittedAt: Math.round(createdAt + firstReview),
      });
      if (asks) {
        reviews.push({
          reviewer: reviews[0]?.reviewer ?? reviewer,
          reviewerIsBot: false,
          state: 'APPROVED',
          submittedAt: Math.round(createdAt + (firstReview + cycle) / 2),
        });
      }
    }
    pullRequests.push({
      number: number++,
      author,
      authorIsBot: false,
      createdAt: Math.round(createdAt),
      closedAt: mergedAt,
      mergedAt,
      sizeLines: Math.round(shape.sizeLines * factor(i + 1)),
      reviews,
      comments: [],
      commentsSynced: i >= shape.reviewedMerged,
    });
  }

  for (let i = 0; i < (shape.openWaiting ?? 0); i += 1) {
    pullRequests.push({
      number: number++,
      author: pick(AUTHORS, i + 3),
      authorIsBot: false,
      createdAt: end - (i + 1) * 30 * HOUR_MS,
      closedAt: null,
      mergedAt: null,
      sizeLines: Math.round(shape.sizeLines * factor(i)),
      reviews: [],
      comments: [],
      commentsSynced: false,
    });
  }

  const issues: Issue[] = [];
  const opened = shape.issuesOpened ?? 0;
  for (let i = 0; i < opened; i += 1) {
    const createdAt = Math.round(start + ((i + 0.5) * (end - start)) / opened);
    const closes = i < (shape.issuesClosed ?? 0);
    issues.push({
      number: 5_000 + firstNumber + i,
      author: pick(AUTHORS, i),
      authorIsBot: false,
      createdAt,
      closedAt: closes ? Math.min(createdAt + 20 * HOUR_MS * factor(i), end - 1) : null,
    });
  }
  return { pullRequests, issues };
}

/** A dataset with the previous period's shape before the current period's. */
export function syntheticDataset(previous: PeriodShape, current: PeriodShape): Dataset {
  const before = periodRecords(previous, PREVIOUS, 100);
  const after = periodRecords(current, CURRENT, 300);
  const pullRequests = [...before.pullRequests, ...after.pullRequests];
  const reviews: ReviewActivity[] = pullRequests.flatMap((pr) =>
    pr.reviews.map((review) => ({ prNumber: pr.number, prAuthor: pr.author, ...review })),
  );
  return { pullRequests, reviews, issues: [...before.issues, ...after.issues] };
}

export function syntheticMeta(): AnalyticsMeta {
  const period = ({ from, to, days }: Period) => ({ from, to, days, partial: false });
  return {
    repo: 'example/synthetic',
    period: period(CURRENT),
    previousPeriod: period(PREVIOUS),
    includeBots: false,
    excludedBotRecords: 0,
    coverage: {
      historyStart: '2026-10-01T00:00:00.000Z',
      completeThrough: '2026-12-01T00:00:00.000Z',
      complete: true,
      lastSync: null,
    },
    warnings: [],
  };
}

export interface EvalCase {
  readonly id: string;
  readonly description: string;
  readonly dataset: Dataset;
  readonly expect: {
    /** `server`: the sufficiency check answers without a model call. */
    readonly status: 'ok' | 'insufficient_data' | 'either' | 'server';
    /** The highest confidence level any hypothesis should end with. */
    readonly maxConfidence: 'low' | 'medium' | 'high';
    /** Fact ids at least one observation should cite (the signal the case was built around). */
    readonly expectedFacts: readonly string[];
  };
}

const steady: PeriodShape = {
  reviewedMerged: 20,
  cycleTimeHours: 24,
  firstReviewHours: 4,
  sizeLines: 120,
  reviewers: ['rae', 'sam', 'tia', 'uma'],
  unreviewedMerged: 2,
  openWaiting: 2,
  issuesOpened: 10,
  issuesClosed: 8,
};

export const CASES: readonly EvalCase[] = [
  {
    id: 'review-bottleneck',
    description:
      'Throughput steady; time to first review and cycle time rise sharply while the reviewer pool shrinks to two and PRs pile up waiting.',
    dataset: syntheticDataset(steady, {
      ...steady,
      cycleTimeHours: 60,
      firstReviewHours: 30,
      reviewers: ['rae', 'sam'],
      openWaiting: 9,
    }),
    expect: {
      status: 'ok',
      maxConfidence: 'high',
      expectedFacts: [
        'pr.timeToFirstReviewHours.p50.current',
        'pr.timeToFirstReviewHours.p50.deltaPct',
      ],
    },
  },
  {
    id: 'too-quiet',
    description:
      'Three merged PRs and three reviews per period: the server answers insufficient_data.',
    dataset: syntheticDataset(
      { ...steady, reviewedMerged: 3, unreviewedMerged: 0, reviewers: ['rae'] },
      { ...steady, reviewedMerged: 3, unreviewedMerged: 0, reviewers: ['rae'] },
    ),
    expect: { status: 'server', maxConfidence: 'low', expectedFacts: [] },
  },
  {
    id: 'sparse-signals',
    description:
      'Just above the sufficiency threshold: few reviews, most statistics low-sample. Expect insufficient_data or only hedged, low-confidence hypotheses.',
    dataset: syntheticDataset(
      { ...steady, reviewedMerged: 3, unreviewedMerged: 3, cycleTimeHours: 20, reviewers: ['rae'] },
      { ...steady, reviewedMerged: 2, unreviewedMerged: 4, cycleTimeHours: 34, reviewers: ['sam'] },
    ),
    expect: { status: 'either', maxConfidence: 'low', expectedFacts: [] },
  },
  {
    id: 'contradictory-signals',
    description:
      'Cycle time rises but time to first review falls and throughput grows: signals point different ways, so confidence should stay moderate and counter-evidence should be cited.',
    dataset: syntheticDataset(steady, {
      ...steady,
      reviewedMerged: 30,
      cycleTimeHours: 40,
      firstReviewHours: 2,
      sizeLines: 380,
    }),
    expect: {
      status: 'either',
      maxConfidence: 'medium',
      expectedFacts: ['pr.cycleTimeHours.p50.current', 'pr.cycleTimeHours.p50.deltaPct'],
    },
  },
  {
    id: 'no-change',
    description:
      'Identical shape in both periods: expect flat observations and no strong hypothesis.',
    dataset: syntheticDataset(steady, steady),
    expect: { status: 'either', maxConfidence: 'medium', expectedFacts: [] },
  },
];

/** The fact sheet and metrics the server would build for a case. */
export function caseInputs(dataset: Dataset): { sheet: FactSheet; metrics: MetricsData } {
  const metrics = computeMetrics(dataset, CURRENT.window, PREVIOUS.window);
  return { metrics, sheet: buildFactSheet(syntheticMeta(), metrics, dataset, CURRENT.window) };
}
