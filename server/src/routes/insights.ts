import {
  InsightQuerySchema,
  InsightResponseSchema,
  RepoParamsSchema,
} from '@engineering-pulse/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireApiKey } from '../http/auth.js';
import { HttpProblem } from '../http/problem.js';
import { costlyRoute, type RateLimits } from '../http/security.js';
import type { ZodTypeProvider } from '../http/zod.js';
import { buildFactSheet } from '../insights/facts.js';
import { LlmError } from '../insights/llm.js';
import type { InsightService } from '../insights/service.js';
import { computeMetrics } from '../metrics/compute.js';
import { previousPeriod } from '../metrics/window.js';
import { type AnalyticsRouteOptions, resolveContext } from './analytics.js';

export interface InsightRouteOptions extends AnalyticsRouteOptions {
  /** Undefined when `ANTHROPIC_API_KEY` is not set: the route answers 503. */
  readonly insights: InsightService | undefined;
  readonly apiKey: string | undefined;
  readonly rateLimits: RateLimits;
}

/** PLAN.md §7.9: provider failures as HTTP problems. Messages never carry model content. */
function toProblem(error: LlmError, reply: FastifyReply): HttpProblem {
  switch (error.code) {
    case 'LLM_TIMEOUT':
      return new HttpProblem(504, 'LLM_TIMEOUT', 'The model did not respond in time');
    case 'LLM_UNAVAILABLE':
      if (error.details.retryAfterSeconds !== undefined) {
        void reply.header('retry-after', String(error.details.retryAfterSeconds));
      }
      return new HttpProblem(503, 'LLM_UNAVAILABLE', error.message);
    case 'LLM_REFUSED':
      return new HttpProblem(502, 'LLM_REFUSED', error.message);
    case 'LLM_OUTPUT_INVALID':
      return new HttpProblem(502, 'LLM_OUTPUT_INVALID', error.message);
  }
}

export function registerInsightRoutes(app: FastifyInstance, options: InsightRouteOptions): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const checkKey = requireApiKey(options.apiKey);

  routes.get(
    '/api/v1/repos/:owner/:repo/insights',
    {
      // A cache miss costs a model call, so every insight request counts as costly.
      config: costlyRoute(options.rateLimits),
      schema: {
        params: RepoParamsSchema,
        querystring: InsightQuerySchema,
        response: { 200: InsightResponseSchema },
      },
    },
    async (request, reply) => {
      const { insights } = options;
      if (insights === undefined) {
        throw new HttpProblem(
          503,
          'LLM_NOT_CONFIGURED',
          'Insights need ANTHROPIC_API_KEY; the metric endpoints work without it',
        );
      }
      // A refresh always costs a model call, so it is protected like syncs.
      if (request.query.refresh) await checkKey(request, reply);

      const context = resolveContext(options, request.params, request.query, true);
      const { dataset, meta } = context.load();
      const { period } = context;
      const metrics = computeMetrics(dataset, period.window, previousPeriod(period).window);
      const sheet = buildFactSheet(meta, metrics, dataset, period.window);

      try {
        const data = await insights.get(
          {
            repoId: context.repoId,
            periodFrom: period.from,
            periodTo: period.to,
            sheet,
            metrics,
            refresh: request.query.refresh,
          },
          request.log,
        );
        return { meta, data };
      } catch (error) {
        throw error instanceof LlmError ? toProblem(error, reply) : error;
      }
    },
  );
}
