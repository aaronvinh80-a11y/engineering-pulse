import { z } from 'zod';

/** Longest analytics period, in days (PLAN.md §3). */
export const MAX_RANGE_DAYS = 180;
export const DEFAULT_RANGE_DAYS = 28;
export const MAX_LEADERBOARD_LIMIT = 50;
export const DEFAULT_LEADERBOARD_LIMIT = 10;
/** A statistic over fewer values than this is flagged `lowSample` (PLAN.md §3). */
export const LOW_SAMPLE_N = 5;

/** A UTC calendar date, `YYYY-MM-DD`, that exists (no 2026-02-30). */
export const DaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date in YYYY-MM-DD format')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'must be a valid calendar date');

const BooleanParamSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

export const AnalyticsQuerySchema = z
  .object({
    from: DaySchema.optional(),
    to: DaySchema.optional(),
    includeBots: BooleanParamSchema,
  })
  .strict();
export type AnalyticsQuery = z.output<typeof AnalyticsQuerySchema>;

export const LeaderboardQuerySchema = AnalyticsQuerySchema.extend({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_LEADERBOARD_LIMIT)
    .default(DEFAULT_LEADERBOARD_LIMIT),
}).strict();

// ---- Envelope -------------------------------------------------------------------------------

export const PeriodSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.number().int(),
  /** The period includes today (UTC), which is not over yet. */
  partial: z.boolean(),
});
export type PeriodResponse = z.infer<typeof PeriodSchema>;

export const LastSyncSchema = z.object({
  id: z.string(),
  status: z.enum(['running', 'succeeded', 'failed']),
  finishedAt: z.string().nullable(),
});

export const CoverageSchema = z.object({
  historyStart: z.string(),
  completeThrough: z.string(),
  /** False when the period ends after `completeThrough`: recent activity may be missing. */
  complete: z.boolean(),
  lastSync: LastSyncSchema.nullable(),
});

export const AnalyticsMetaSchema = z.object({
  repo: z.string(),
  period: PeriodSchema,
  previousPeriod: PeriodSchema.nullable(),
  includeBots: z.boolean(),
  /** Bot-authored PRs and issues and bot reviews left out of this period's figures. */
  excludedBotRecords: z.number().int(),
  coverage: CoverageSchema,
  warnings: z.array(z.string()),
});
export type AnalyticsMeta = z.infer<typeof AnalyticsMetaSchema>;

// ---- Comparisons ----------------------------------------------------------------------------

const nullableNumber = z.number().nullable();

export const CountComparisonSchema = z.object({
  current: z.number().int(),
  previous: z.number().int(),
  delta: z.number().int(),
  /** `delta / previous × 100`, one decimal; null when `previous ≤ 0`. */
  deltaPct: nullableNumber,
});
export type CountComparison = z.infer<typeof CountComparisonSchema>;

function distributionComparisonSchema<K extends string>(keys: readonly [K, ...K[]]) {
  // Object.fromEntries cannot express the key type; the cast restores it.
  const stats = z.object(
    Object.fromEntries(keys.map((key) => [key, nullableNumber])) as Record<
      K,
      typeof nullableNumber
    >,
  );
  const sample = stats.extend({ n: z.number().int() });
  return z.object({
    current: sample,
    previous: sample,
    delta: stats,
    deltaPct: stats,
    /** Either side has fewer than 5 values. */
    lowSample: z.boolean(),
  });
}

export const P50ComparisonSchema = distributionComparisonSchema(['p50']);
export const P50P90ComparisonSchema = distributionComparisonSchema(['p50', 'p90']);
export const P50P75P90ComparisonSchema = distributionComparisonSchema(['p50', 'p75', 'p90']);
export type P50Comparison = z.infer<typeof P50ComparisonSchema>;
export type P50P90Comparison = z.infer<typeof P50P90ComparisonSchema>;
export type P50P75P90Comparison = z.infer<typeof P50P75P90ComparisonSchema>;

const RateSchema = z.object({ value: nullableNumber, n: z.number().int() });

export const RateComparisonSchema = z.object({
  current: RateSchema,
  previous: RateSchema,
  delta: nullableNumber,
  deltaPct: nullableNumber,
  lowSample: z.boolean(),
});
export type RateComparison = z.infer<typeof RateComparisonSchema>;

// ---- Metrics --------------------------------------------------------------------------------

const GroupSchema = z.object({ count: z.number().int(), share: nullableNumber });

export const FeedbackGroupsSchema = z.object({
  reviewed: GroupSchema,
  commentedOnly: GroupSchema,
  noHumanFeedback: GroupSchema,
  /** Merged PRs whose comments were never synced, so their group is unknown. Not in shares. */
  unknown: z.number().int(),
});
export type FeedbackGroups = z.infer<typeof FeedbackGroupsSchema>;

export const SIZE_BUCKETS = ['XS', 'S', 'M', 'L', 'XL'] as const;
export type SizeBucket = (typeof SIZE_BUCKETS)[number];

export const AnomaliesSchema = z.object({
  /** Durations that would be negative, per statistic; excluded from it, never clamped. */
  negativeDurations: z.record(z.string(), z.number().int()),
  /** Merged PRs without a known size; excluded from size statistics. */
  sizeUnknown: z.number().int(),
});

export const MetricsDataSchema = z.object({
  pullRequests: z.object({
    prsOpened: CountComparisonSchema,
    prsMerged: CountComparisonSchema,
    prsClosedUnmerged: CountComparisonSchema,
    cycleTimeHours: P50P75P90ComparisonSchema,
    mergedByFeedback: z.object({ current: FeedbackGroupsSchema, previous: FeedbackGroupsSchema }),
    cycleTimeByFeedback: z.object({
      reviewed: P50ComparisonSchema,
      commentedOnly: P50ComparisonSchema,
      noHumanFeedback: P50ComparisonSchema,
    }),
    timeToFirstReviewHours: P50P90ComparisonSchema,
    reviewToMergeHours: P50P90ComparisonSchema,
    changesRequestedRate: RateComparisonSchema,
    prSizeLines: P50ComparisonSchema,
    cycleTimeBySize: z.object({
      XS: P50ComparisonSchema,
      S: P50ComparisonSchema,
      M: P50ComparisonSchema,
      L: P50ComparisonSchema,
      XL: P50ComparisonSchema,
    }),
    openPrBacklog: CountComparisonSchema,
    openPrBacklogOlderThan7Days: CountComparisonSchema,
    awaitingFirstReview: CountComparisonSchema,
    awaitingFirstReviewAgeHours: P50ComparisonSchema,
  }),
  reviews: z.object({
    reviewsSubmitted: CountComparisonSchema,
    prsReviewed: CountComparisonSchema,
    activeReviewers: CountComparisonSchema,
    topReviewerShare: RateComparisonSchema,
    top2ReviewerShare: RateComparisonSchema,
  }),
  issues: z.object({
    issuesOpened: CountComparisonSchema,
    issuesClosed: CountComparisonSchema,
    issueNetFlow: CountComparisonSchema,
    issueTimeToCloseHours: P50ComparisonSchema,
    openIssueBacklog: CountComparisonSchema,
  }),
  anomalies: z.object({ current: AnomaliesSchema, previous: AnomaliesSchema }),
});
export type MetricsData = z.infer<typeof MetricsDataSchema>;

export const MetricsResponseSchema = z.object({
  meta: AnalyticsMetaSchema,
  data: MetricsDataSchema,
});
export type MetricsResponse = z.infer<typeof MetricsResponseSchema>;

// ---- Leaderboards ---------------------------------------------------------------------------

export const LeaderboardsDataSchema = z.object({
  topAuthors: z.array(z.object({ login: z.string(), prsMerged: z.number().int() })),
  topReviewers: z.array(
    z.object({
      login: z.string(),
      reviews: z.number().int(),
      approvals: z.number().int(),
      changesRequested: z.number().int(),
      prsReviewed: z.number().int(),
    }),
  ),
});
export type LeaderboardsData = z.infer<typeof LeaderboardsDataSchema>;

export const LeaderboardsResponseSchema = z.object({
  meta: AnalyticsMetaSchema,
  data: LeaderboardsDataSchema,
});
export type LeaderboardsResponse = z.infer<typeof LeaderboardsResponseSchema>;

// ---- Trends ---------------------------------------------------------------------------------

const P50Schema = z.object({ p50: nullableNumber, n: z.number().int() });

export const TrendBucketSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.number().int(),
  /** Shorter than 7 days (the last bucket of a period that is not a whole number of weeks). */
  partial: z.boolean(),
  prsOpened: z.number().int(),
  prsMerged: z.number().int(),
  cycleTimeHours: P50Schema,
  timeToFirstReviewHours: P50Schema,
  reviewsSubmitted: z.number().int(),
});
export type TrendBucket = z.infer<typeof TrendBucketSchema>;

export const TrendsResponseSchema = z.object({
  meta: AnalyticsMetaSchema,
  data: z.object({ buckets: z.array(TrendBucketSchema) }),
});
export type TrendsResponse = z.infer<typeof TrendsResponseSchema>;

// ---- Repositories ---------------------------------------------------------------------------

export const RepositorySummarySchema = z.object({
  repo: z.string(),
  historyStart: z.string().nullable(),
  completeThrough: z.string().nullable(),
  lastSync: LastSyncSchema.nullable(),
});
export const RepositoryListResponseSchema = z.object({
  repositories: z.array(RepositorySummarySchema),
});
export type RepositoryListResponse = z.infer<typeof RepositoryListResponseSchema>;

// ---- Insights -------------------------------------------------------------------------------

export const InsightQuerySchema = AnalyticsQuerySchema.extend({
  /** Bypass the cache and call the model again (protected by API_KEY when set). */
  refresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
}).strict();

export const InsightEvidenceSchema = z.object({
  factId: z.string(),
  label: z.string(),
  value: z.number(),
  unit: z.string(),
  /** The value as shown in the text, e.g. `+12.5%` or `31.5 h`. */
  display: z.string(),
  n: z.number().int().nullable(),
  lowSample: z.boolean(),
});
export type InsightEvidence = z.infer<typeof InsightEvidenceSchema>;

export const InsightConfidenceSchema = z.object({
  level: z.enum(['low', 'medium', 'high']),
  score: z.number(),
  capped: z.boolean(),
  capReasons: z.array(
    z.enum([
      'LOW_SAMPLE',
      'SINGLE_SUPPORTING_FACT',
      'CONTRADICTING_EVIDENCE',
      'INCOMPLETE_COVERAGE',
    ]),
  ),
});

export const InsightDataSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  /** `model` when Claude answered; `sufficiency_check` when the server decided without it. */
  source: z.enum(['model', 'sufficiency_check']),
  insufficientDataReason: z.string().nullable(),
  summary: z.string().nullable(),
  observations: z.array(
    z.object({
      text: z.string(),
      direction: z.enum(['increased', 'decreased', 'flat', 'not_applicable']),
      evidence: z.array(InsightEvidenceSchema),
    }),
  ),
  hypotheses: z.array(
    z.object({
      statement: z.string(),
      confidence: InsightConfidenceSchema,
      rationale: z.string(),
      supportingEvidence: z.array(InsightEvidenceSchema),
      contradictingEvidence: z.array(InsightEvidenceSchema),
      alternativeExplanations: z.array(z.string()),
      howToVerify: z.string(),
    }),
  ),
  /** Caveats written by the model. */
  caveats: z.array(z.string()),
  /** Caveats added by the server from coverage, sample sizes and data limitations. */
  dataCaveats: z.array(z.string()),
  /** Confidence is a heuristic evidence-strength rating, not a probability. */
  confidenceNote: z.string(),
  versions: z.object({
    model: z.string().nullable(),
    effort: z.string().nullable(),
    prompt: z.string(),
    outputSchema: z.string(),
    facts: z.string(),
  }),
  generatedAt: z.string(),
  cached: z.boolean(),
});
export type InsightData = z.infer<typeof InsightDataSchema>;

export const InsightResponseSchema = z.object({
  meta: AnalyticsMetaSchema,
  data: InsightDataSchema,
});
export type InsightResponse = z.infer<typeof InsightResponseSchema>;
