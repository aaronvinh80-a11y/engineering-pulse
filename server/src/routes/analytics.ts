import {
  type AnalyticsMeta,
  AnalyticsQuerySchema,
  DEFAULT_RANGE_DAYS,
  LeaderboardQuerySchema,
  LeaderboardsResponseSchema,
  MAX_RANGE_DAYS,
  MetricsResponseSchema,
  type PeriodResponse,
  RepoParamsSchema,
  RepositoryListResponseSchema,
  TrendsResponseSchema,
} from '@engineering-pulse/shared';
import type { FastifyInstance } from 'fastify';
import type { AnalyticsStore } from '../db/analytics-store.js';
import type { GitHubStore } from '../db/github-store.js';
import type { SyncRun, SyncRunStore } from '../db/sync-run-store.js';
import { HttpProblem } from '../http/problem.js';
import type { ZodTypeProvider } from '../http/zod.js';
import {
  applyBotFilter,
  computeLeaderboards,
  computeMetrics,
  computeTrends,
  countBotRecords,
} from '../metrics/compute.js';
import type { Dataset } from '../metrics/types.js';
import { type Period, previousPeriod, resolvePeriod } from '../metrics/window.js';
import { toIsoTimestamp } from '../time.js';

export interface AnalyticsRouteOptions {
  readonly github: GitHubStore;
  readonly runs: SyncRunStore;
  readonly analytics: AnalyticsStore;
  readonly now: () => Date;
}

const lastSyncOf = (run: SyncRun | undefined) =>
  run === undefined ? null : { id: run.id, status: run.status, finishedAt: run.finishedAt };

const toPeriodResponse = (period: Period, partial: boolean): PeriodResponse => ({
  from: period.from,
  to: period.to,
  days: period.days,
  partial,
});

export interface AnalyticsContext {
  readonly repoId: number;
  readonly period: Period;
  /** Loads the bot-filtered dataset and fills in the meta that depends on it. */
  load(): { readonly dataset: Dataset; readonly meta: AnalyticsMeta };
}

/**
 * Resolves the period and applies the completeness rules of PLAN.md §3:
 * 400 for an invalid range; 404 if the repository was never fully synced (409 while its first
 * sync runs); 409 if the data needed starts before the synced history; `complete: false` with a
 * warning when the period ends after the last successful sync started.
 */
export function resolveContext(
  options: AnalyticsRouteOptions,
  params: { owner: string; repo: string },
  query: { from?: string | undefined; to?: string | undefined; includeBots: boolean },
  withPrevious: boolean,
): AnalyticsContext {
  const resolution = resolvePeriod(query, options.now(), {
    defaultDays: DEFAULT_RANGE_DAYS,
    maxDays: MAX_RANGE_DAYS,
  });
  if (!resolution.ok) throw new HttpProblem(400, 'INVALID_RANGE', resolution.message);
  const { period, partial } = resolution;
  const previous = withPrevious ? previousPeriod(period) : null;

  const fullName = `${params.owner}/${params.repo}`;
  const repo = options.github.findRepository(fullName);
  const lastRun = options.runs.latest(fullName);
  if (repo === undefined || repo.historyStart === null || repo.completeThrough === null) {
    if (lastRun?.status === 'running') {
      throw new HttpProblem(
        409,
        'RANGE_NOT_SYNCED',
        `The first sync of ${fullName} is still running`,
      );
    }
    throw new HttpProblem(
      404,
      'REPO_NOT_SYNCED',
      `${fullName} has not been synced; start a sync with POST /api/v1/repos/${fullName}/syncs`,
    );
  }
  const { historyStart, completeThrough } = repo;

  const needed = previous ?? period;
  if (needed.window.start < Date.parse(historyStart)) {
    const which = previous === null ? 'period' : 'previous period';
    throw new HttpProblem(
      409,
      'RANGE_NOT_SYNCED',
      `${repo.fullName} history starts ${historyStart.slice(0, 10)}; the ${which} starts ${needed.from}`,
    );
  }

  const complete = period.window.end <= Date.parse(completeThrough);
  const warnings: string[] = [];
  if (!complete) {
    warnings.push(
      `Data is complete through ${completeThrough}; activity after that time, up to the end of ` +
        `the period, may be missing. Start a sync to refresh it.`,
    );
  }
  if (lastRun?.status === 'failed') {
    warnings.push(
      `The latest sync failed (${lastRun.errorCode ?? 'UNKNOWN'}); figures use data from the ` +
        `last successful sync.`,
    );
  }

  return {
    repoId: repo.id,
    period,
    load() {
      const raw = options.analytics.loadDataset(
        repo.id,
        toIsoTimestamp(new Date(needed.window.start)),
        toIsoTimestamp(new Date(period.window.end)),
      );
      return {
        dataset: applyBotFilter(raw, query.includeBots),
        meta: {
          repo: repo.fullName,
          period: toPeriodResponse(period, partial),
          previousPeriod: previous === null ? null : toPeriodResponse(previous, false),
          includeBots: query.includeBots,
          excludedBotRecords: query.includeBots ? 0 : countBotRecords(raw, period.window),
          coverage: { historyStart, completeThrough, complete, lastSync: lastSyncOf(lastRun) },
          warnings,
        },
      };
    },
  };
}

export function registerAnalyticsRoutes(app: FastifyInstance, options: AnalyticsRouteOptions) {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.get(
    '/api/v1/repos',
    { schema: { response: { 200: RepositoryListResponseSchema } } },
    () => ({
      repositories: options.analytics.listRepositories().map((repo) => ({
        repo: repo.fullName,
        historyStart: repo.historyStart,
        completeThrough: repo.completeThrough,
        lastSync: lastSyncOf(options.runs.latest(repo.fullName)),
      })),
    }),
  );

  routes.get(
    '/api/v1/repos/:owner/:repo/metrics',
    {
      schema: {
        params: RepoParamsSchema,
        querystring: AnalyticsQuerySchema,
        response: { 200: MetricsResponseSchema },
      },
    },
    (request) => {
      const context = resolveContext(options, request.params, request.query, true);
      const { dataset, meta } = context.load();
      const { window } = context.period;
      return { meta, data: computeMetrics(dataset, window, previousPeriod(context.period).window) };
    },
  );

  routes.get(
    '/api/v1/repos/:owner/:repo/leaderboards',
    {
      schema: {
        params: RepoParamsSchema,
        querystring: LeaderboardQuerySchema,
        response: { 200: LeaderboardsResponseSchema },
      },
    },
    (request) => {
      const context = resolveContext(options, request.params, request.query, false);
      const { dataset, meta } = context.load();
      return {
        meta,
        data: computeLeaderboards(dataset, context.period.window, request.query.limit),
      };
    },
  );

  routes.get(
    '/api/v1/repos/:owner/:repo/trends',
    {
      schema: {
        params: RepoParamsSchema,
        querystring: AnalyticsQuerySchema,
        response: { 200: TrendsResponseSchema },
      },
    },
    (request) => {
      const context = resolveContext(options, request.params, request.query, false);
      const { dataset, meta } = context.load();
      return { meta, data: { buckets: computeTrends(dataset, context.period) } };
    },
  );
}
