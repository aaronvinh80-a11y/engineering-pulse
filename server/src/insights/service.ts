import { createHash } from 'node:crypto';
import type { InsightData, MetricsData } from '@engineering-pulse/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { InsightStore } from '../db/insight-store.js';
import { toIsoTimestamp } from '../time.js';
import { FACTS_VERSION, type FactSheet } from './facts.js';
import {
  generateInsight,
  insufficientActivity,
  insufficientInsight,
  InvalidOutputError,
  renderInsight,
} from './generate.js';
import { type InsightModel, LlmError } from './llm.js';
import { PROMPT_VERSION } from './prompt.js';
import { OUTPUT_SCHEMA_VERSION } from './schema.js';

/** JSON with object keys sorted at every level, so equal inputs hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
}

/** PLAN.md §7.8: the fact sheet's values, model, effort and both versions. */
export function cacheKeyOf(sheet: FactSheet, model: InsightModel): string {
  const input = canonicalJson({
    sheet,
    model: model.model,
    effort: model.effort,
    prompt: PROMPT_VERSION,
    outputSchema: OUTPUT_SCHEMA_VERSION,
  });
  return createHash('sha256').update(input).digest('hex');
}

export interface InsightRequest {
  readonly repoId: number;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly sheet: FactSheet;
  readonly metrics: MetricsData;
  readonly refresh: boolean;
}

export interface InsightServiceOptions {
  readonly store: InsightStore;
  readonly model: InsightModel;
  readonly now: () => Date;
}

/**
 * Sufficiency check, then cache, then the model. Identical concurrent requests share one model
 * call. Only validated output is cached; failures propagate as `LlmError` and are not stored.
 */
export class InsightService {
  private readonly inFlight = new Map<string, Promise<InsightData>>();

  constructor(private readonly options: InsightServiceOptions) {}

  private get versions() {
    return {
      model: this.options.model.model,
      effort: this.options.model.effort,
      promptVersion: PROMPT_VERSION,
      schemaVersion: OUTPUT_SCHEMA_VERSION,
      factsVersion: FACTS_VERSION,
    };
  }

  async get(request: InsightRequest, log: FastifyBaseLogger): Promise<InsightData> {
    const { model, store, now } = this.options;
    const generatedAt = toIsoTimestamp(now());

    const reason = insufficientActivity(request.metrics);
    if (reason !== null) {
      log.info(
        { insight: { ...this.versions, outcome: 'insufficient_data', modelCalled: false } },
        'insight',
      );
      return insufficientInsight(reason, request.sheet, generatedAt);
    }

    const cacheKey = cacheKeyOf(request.sheet, model);
    if (!request.refresh) {
      const cached = store.get(cacheKey);
      if (cached !== undefined) {
        log.info({ insight: { ...this.versions, cacheHit: true } }, 'insight');
        return { ...cached, cached: true };
      }
    }

    const pending = this.inFlight.get(cacheKey);
    if (pending !== undefined) {
      log.info({ insight: { ...this.versions, cacheHit: false, joinedInFlight: true } }, 'insight');
      return pending;
    }
    const call = this.generate(cacheKey, request, generatedAt, log).finally(() =>
      this.inFlight.delete(cacheKey),
    );
    this.inFlight.set(cacheKey, call);
    return call;
  }

  private async generate(
    cacheKey: string,
    request: InsightRequest,
    generatedAt: string,
    log: FastifyBaseLogger,
  ): Promise<InsightData> {
    const { model, store, now } = this.options;
    const logBase = { ...this.versions, cacheHit: false, refresh: request.refresh };
    let result: Awaited<ReturnType<typeof generateInsight>>;
    try {
      result = await generateInsight(model, request.sheet);
    } catch (error) {
      const stats = error instanceof InvalidOutputError ? error.stats : undefined;
      log.warn(
        {
          insight: {
            ...logBase,
            outcome: 'error',
            code: error instanceof LlmError ? error.code : 'UNEXPECTED',
            ...(stats === undefined
              ? {}
              : {
                  servedBy: stats.model,
                  validation: 'failed',
                  attempts: stats.attempts,
                  failedChecks: stats.failedAttempts,
                  inputTokens: stats.inputTokens,
                  outputTokens: stats.outputTokens,
                  latencyMs: stats.latencyMs,
                }),
          },
        },
        'insight',
      );
      throw error;
    }

    const { output, stats } = result;
    const data = renderInsight(
      output,
      request.sheet,
      { model: stats.model, effort: model.effort },
      generatedAt,
    );
    store.put({
      cacheKey,
      repoId: request.repoId,
      periodFrom: request.periodFrom,
      periodTo: request.periodTo,
      model: stats.model,
      promptVersion: PROMPT_VERSION,
      schemaVersion: OUTPUT_SCHEMA_VERSION,
      factsVersion: FACTS_VERSION,
      data,
      inputTokens: stats.inputTokens,
      outputTokens: stats.outputTokens,
      latencyMs: stats.latencyMs,
      createdAt: toIsoTimestamp(now()),
    });
    log.info(
      {
        insight: {
          ...logBase,
          servedBy: stats.model,
          outcome: output.status,
          validation: stats.failedAttempts.length === 0 ? 'passed' : 'passed_on_retry',
          attempts: stats.attempts,
          failedChecks: stats.failedAttempts,
          inputTokens: stats.inputTokens,
          outputTokens: stats.outputTokens,
          cacheReadInputTokens: stats.cacheReadInputTokens,
          latencyMs: stats.latencyMs,
        },
      },
      'insight',
    );
    return data;
  }
}
