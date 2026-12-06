import { InsightResponseSchema, ProblemDetailsSchema } from '@engineering-pulse/shared';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { CASES, caseInputs } from '../eval/cases.js';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { LlmError } from '../src/insights/llm.js';
import { SYSTEM_PROMPT } from '../src/insights/prompt.js';
import { loggerOptions } from '../src/logger.js';
import { migratedDb } from './db-helpers.js';
import { type Answer, FakeModel, validOutput } from './fixtures/insights.js';
import { recordSync, seedDataset, seedWorksheet } from './fixtures/seed.js';
import { captureStream, TEST_SECRETS, testConfig } from './helpers.js';

// Mocked: the /insights route over an in-memory database with a scripted model.

const NOW = new Date('2026-12-06T12:00:00.000Z');
const URL_BASE = '/api/v1/repos/fastify/fastify/insights';
const RANGE = 'from=2026-11-15&to=2026-11-28';
const AUTH = { authorization: `Bearer ${TEST_SECRETS.apiKey}` };

const bottleneck = CASES.find((c) => c.id === 'review-bottleneck');
if (bottleneck === undefined) throw new Error('missing case');
const bottleneckDataset = bottleneck.dataset;
const { sheet } = caseInputs(bottleneckDataset);

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function setup(
  answers: Answer[],
  options: {
    config?: Partial<Config>;
    model?: null;
    seed?: 'bottleneck' | 'worksheet' | 'none';
  } = {},
) {
  const db: Database = migratedDb();
  const seed = options.seed ?? 'bottleneck';
  if (seed === 'bottleneck') seedDataset(db, bottleneckDataset);
  if (seed === 'worksheet') seedWorksheet(db);
  if (seed !== 'none') {
    recordSync(db, {
      id: '00000000-0000-4000-8000-000000000001',
      historyFloor: '2026-10-01T00:00:00Z',
      startedAt: '2026-12-01T00:00:00Z',
      outcome: 'succeed',
    });
  }
  const model = new FakeModel(answers);
  const capture = captureStream();
  app = buildApp({
    config: testConfig(options.config),
    db,
    logger: { ...loggerOptions('info'), stream: capture.stream },
    now: () => NOW,
    insightModel: options.model === null ? null : model,
  });
  const current = app;
  const get = (query = RANGE, headers: Record<string, string> = {}) =>
    current.inject({ method: 'GET', url: `${URL_BASE}?${query}`, headers });
  return { db, model, get, logs: capture.lines };
}

function problemOf(response: { statusCode: number; json: () => unknown }) {
  const body = ProblemDetailsSchema.parse(response.json());
  expect(body.status).toBe(response.statusCode);
  return body;
}

describe('GET insights (mocked)', () => {
  it('answers 503 LLM_NOT_CONFIGURED without an Anthropic key', async () => {
    const { get } = setup([], { model: null });
    const response = await get();
    expect(response.statusCode).toBe(503);
    expect(problemOf(response).code).toBe('LLM_NOT_CONFIGURED');
  });

  it('builds the default model from config and still answers 503 when the key is absent', async () => {
    const db = migratedDb();
    app = buildApp({ config: testConfig({ anthropicApiKey: undefined }), db, logger: false });
    const response = await app.inject({ method: 'GET', url: URL_BASE });
    expect(problemOf(response).code).toBe('LLM_NOT_CONFIGURED');
  });

  it('applies the coverage rules of the metric endpoints', async () => {
    const { get, model } = setup([], { seed: 'none' });
    expect(problemOf(await get()).code).toBe('REPO_NOT_SYNCED');
    expect(model.calls).toHaveLength(0);
  });

  it('rejects an unknown query parameter', async () => {
    const { get } = setup([]);
    expect(problemOf(await get(`${RANGE}&prompt=hello`)).code).toBe('VALIDATION_ERROR');
  });

  it('returns insufficient_data without calling the model for a quiet period', async () => {
    const { get, model } = setup([], { seed: 'worksheet' });
    const response = await get('from=2026-11-08&to=2026-11-14');
    expect(response.statusCode).toBe(200);
    const { data } = InsightResponseSchema.parse(response.json());
    expect(data).toMatchObject({
      status: 'insufficient_data',
      source: 'sufficiency_check',
      observations: [],
      versions: { model: null, effort: null },
    });
    expect(model.calls).toHaveLength(0);
  });

  it('returns a validated insight, then serves the identical request from the cache', async () => {
    const { get, model, db, logs } = setup([validOutput(sheet)]);

    const first = await get();
    expect(first.statusCode).toBe(200);
    const one = InsightResponseSchema.parse(first.json());
    expect(one.meta.period).toMatchObject({ from: '2026-11-15', to: '2026-11-28' });
    expect(one.data).toMatchObject({
      status: 'ok',
      source: 'model',
      cached: false,
      versions: { model: 'claude-sonnet-5-5', effort: 'medium' },
    });
    expect(one.data.summary).toContain('28.8 h');

    const second = await get();
    const two = InsightResponseSchema.parse(second.json());
    expect(two.data.cached).toBe(true);
    expect({ ...two.data, cached: false }).toEqual(one.data);
    expect(model.calls).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM insights').get()).toEqual({ n: 1 });

    const insightLogs = logs()
      .map((line) => JSON.parse(line) as { msg?: string; insight?: Record<string, unknown> })
      .filter((entry) => entry.msg === 'insight');
    expect(insightLogs.map((entry) => entry.insight?.cacheHit)).toEqual([false, true]);
    expect(insightLogs[0]?.insight).toMatchObject({
      validation: 'passed',
      attempts: 1,
      inputTokens: 1000,
      outputTokens: 200,
      promptVersion: '1',
    });
    const all = logs().join('\n');
    expect(all).not.toContain(SYSTEM_PROMPT.slice(0, 60));
    expect(all).not.toContain('Review capacity may have become a bottleneck');
    expect(all).not.toContain(TEST_SECRETS.anthropicApiKey);
  });

  it('shares one model call between identical concurrent requests', async () => {
    const { get, model } = setup([validOutput(sheet)]);
    const responses = await Promise.all([get(), get()]);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(model.calls).toHaveLength(1);
  });

  it('requires the API key to refresh, and refreshing calls the model again', async () => {
    const { get, model } = setup([validOutput(sheet), validOutput(sheet)]);
    await get();

    const denied = await get(`${RANGE}&refresh=true`);
    expect(denied.statusCode).toBe(401);
    expect(problemOf(denied).code).toBe('UNAUTHORIZED');
    expect(model.calls).toHaveLength(1);

    const refreshed = await get(`${RANGE}&refresh=true`, AUTH);
    expect(InsightResponseSchema.parse(refreshed.json()).data.cached).toBe(false);
    expect(model.calls).toHaveLength(2);
  });

  it('allows a refresh without a key when no API_KEY is configured (local use)', async () => {
    const { get, model } = setup([validOutput(sheet)], { config: { apiKey: undefined } });
    expect((await get(`${RANGE}&refresh=true`)).statusCode).toBe(200);
    expect(model.calls).toHaveLength(1);
  });

  it('answers 502 LLM_OUTPUT_INVALID after two invalid answers and caches nothing', async () => {
    const bad = { ...validOutput(sheet), summary: 'Up 7x.' };
    const { get, model, db, logs } = setup([bad, bad, validOutput(sheet)]);
    const response = await get();
    expect(response.statusCode).toBe(502);
    expect(problemOf(response).code).toBe('LLM_OUTPUT_INVALID');
    expect(db.prepare('SELECT COUNT(*) AS n FROM insights').get()).toEqual({ n: 0 });
    const failure = logs()
      .map((line) => JSON.parse(line) as { msg?: string; insight?: Record<string, unknown> })
      .find((entry) => entry.msg === 'insight');
    expect(failure?.insight).toMatchObject({
      validation: 'failed',
      attempts: 2,
      failedChecks: [['DIGITS_IN_PROSE'], ['DIGITS_IN_PROSE']],
    });
    expect(logs().join('\n')).not.toContain('Up 7x.');

    expect((await get()).statusCode).toBe(200);
    expect(model.calls).toHaveLength(3);
  });

  it.each([
    [new LlmError('LLM_TIMEOUT', 'slow'), 504, 'LLM_TIMEOUT'],
    [
      new LlmError('LLM_REFUSED', 'The model declined to answer (category: cyber)'),
      502,
      'LLM_REFUSED',
    ],
    [new LlmError('LLM_UNAVAILABLE', 'overloaded', { status: 529 }), 503, 'LLM_UNAVAILABLE'],
  ] as const)('maps %o to %i', async (error, status, code) => {
    const { get } = setup([error]);
    const response = await get();
    expect(response.statusCode).toBe(status);
    expect(problemOf(response).code).toBe(code);
  });

  it('passes Retry-After through when the provider gives one', async () => {
    const { get } = setup([
      new LlmError('LLM_UNAVAILABLE', 'rate limited', { status: 429, retryAfterSeconds: 30 }),
    ]);
    const response = await get();
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('30');
  });
});
