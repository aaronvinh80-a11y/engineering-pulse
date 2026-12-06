import {
  LeaderboardsResponseSchema,
  MetricsResponseSchema,
  ProblemDetailsSchema,
  RepositoryListResponseSchema,
  TrendsResponseSchema,
} from '@engineering-pulse/shared';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { migratedDb } from './db-helpers.js';
import { recordSync, seedWorksheet } from './fixtures/seed.js';
import { testConfig } from './helpers.js';

// Mocked: routes over an in-memory database seeded with the worksheet dataset.

const NOW = new Date('2026-12-06T12:00:00.000Z');
const RUN_1 = '00000000-0000-4000-8000-000000000001';
const RUN_2 = '00000000-0000-4000-8000-000000000002';
const BASE = '/api/v1/repos/fastify/fastify';
const WORKSHEET = 'from=2026-11-08&to=2026-11-14';

let db: Database;
let app: FastifyInstance;

beforeEach(() => {
  db = migratedDb();
  app = buildApp({ config: testConfig(), db, logger: false, now: () => NOW });
});

afterEach(async () => {
  await app.close();
});

/** Worksheet data, synced on 2026-12-01 with history from 2026-10-01. */
function seedSynced() {
  seedWorksheet(db);
  recordSync(db, {
    id: RUN_1,
    historyFloor: '2026-10-01T00:00:00Z',
    startedAt: '2026-12-01T00:00:00Z',
    outcome: 'succeed',
  });
}

const get = (url: string) => app.inject({ method: 'GET', url });

async function problem(url: string) {
  const response = await get(url);
  // The body's `status` must equal the HTTP status; checking both catches a mismatch.
  const body = ProblemDetailsSchema.parse(response.json());
  expect(body.status).toBe(response.statusCode);
  return body;
}

describe('GET metrics', () => {
  it('serves the worksheet values end to end, through the database', async () => {
    seedSynced();
    const response = await get(`${BASE}/metrics?${WORKSHEET}`);
    expect(response.statusCode).toBe(200);
    const { meta, data } = MetricsResponseSchema.parse(response.json());
    expect(meta).toEqual({
      repo: 'fastify/fastify',
      period: { from: '2026-11-08', to: '2026-11-14', days: 7, partial: false },
      previousPeriod: { from: '2026-11-01', to: '2026-11-07', days: 7, partial: false },
      includeBots: false,
      excludedBotRecords: 3,
      coverage: {
        historyStart: '2026-10-01T00:00:00.000Z',
        completeThrough: '2026-12-01T00:00:00.000Z',
        complete: true,
        lastSync: { id: RUN_1, status: 'succeeded', finishedAt: '2026-12-01T00:01:00.000Z' },
      },
      warnings: [],
    });
    // A selection of worksheet values; metrics.test.ts checks every one on the pure functions.
    expect(data.pullRequests.prsOpened).toEqual({
      current: 7,
      previous: 3,
      delta: 4,
      deltaPct: 133.3,
    });
    expect(data.pullRequests.cycleTimeHours.current).toEqual({
      p50: 24,
      p75: 36,
      p90: 115.2,
      n: 5,
    });
    expect(data.pullRequests.mergedByFeedback.current.commentedOnly).toEqual({
      count: 1,
      share: 0.2,
    });
    expect(data.pullRequests.timeToFirstReviewHours.current).toEqual({ p50: 27, p90: 43.8, n: 2 });
    expect(data.pullRequests.awaitingFirstReviewAgeHours.previous).toEqual({ p50: 456, n: 1 });
    expect(data.pullRequests.prSizeLines.current).toEqual({ p50: 25, n: 4 });
    expect(data.reviews.reviewsSubmitted.current).toBe(6);
    expect(data.issues.issueTimeToCloseHours.current).toEqual({ p50: 90, n: 2 });
    expect(data.anomalies.current).toEqual({
      negativeDurations: { timeToFirstReviewHours: 1 },
      sizeUnknown: 1,
    });
  });

  it('includes bots when asked', async () => {
    seedSynced();
    const response = await get(`${BASE}/metrics?${WORKSHEET}&includeBots=true`);
    const { meta, data } = MetricsResponseSchema.parse(response.json());
    expect(meta).toMatchObject({ includeBots: true, excludedBotRecords: 0 });
    expect(data.pullRequests.prsOpened.current).toBe(8);
    expect(data.reviews.reviewsSubmitted.current).toBe(7);
  });

  it('defaults to the 28 days ending yesterday and matches repo names case-insensitively', async () => {
    seedSynced();
    const response = await get('/api/v1/repos/Fastify/FASTIFY/metrics');
    expect(response.statusCode).toBe(200);
    const { meta } = MetricsResponseSchema.parse(response.json());
    expect(meta.repo).toBe('fastify/fastify');
    expect(meta.period).toEqual({ from: '2026-11-08', to: '2026-12-05', days: 28, partial: false });
  });

  it('flags data after the last successful sync as incomplete', async () => {
    seedSynced();
    const response = await get(`${BASE}/metrics?from=2026-11-25&to=2026-12-06`);
    expect(response.statusCode).toBe(200);
    const { meta } = MetricsResponseSchema.parse(response.json());
    expect(meta.period.partial).toBe(true);
    expect(meta.coverage.complete).toBe(false);
    expect(meta.warnings).toEqual([expect.stringContaining('complete through 2026-12-01')]);
  });

  it('warns when the latest sync failed and serves the last successful data', async () => {
    seedSynced();
    recordSync(db, {
      id: RUN_2,
      historyFloor: '2026-10-01T00:00:00Z',
      startedAt: '2026-12-05T00:00:00Z',
      outcome: 'fail',
    });
    const response = await get(`${BASE}/metrics?${WORKSHEET}`);
    const { meta } = MetricsResponseSchema.parse(response.json());
    expect(meta.coverage).toMatchObject({
      completeThrough: '2026-12-01T00:00:00.000Z',
      complete: true,
      lastSync: { id: RUN_2, status: 'failed' },
    });
    expect(meta.warnings).toEqual([
      expect.stringContaining('latest sync failed (UPSTREAM_TIMEOUT)'),
    ]);
  });

  it('answers 409 when the previous period starts before the synced history', async () => {
    seedSynced();
    const result = await problem(`${BASE}/metrics?from=2026-10-01&to=2026-10-07`);
    expect(result).toMatchObject({ status: 409, code: 'RANGE_NOT_SYNCED' });
    expect(result.detail).toBe(
      'fastify/fastify history starts 2026-10-01; the previous period starts 2026-09-24',
    );
  });

  it('answers 404 for a repository that was never synced', async () => {
    expect(await problem(`${BASE}/metrics`)).toMatchObject({
      status: 404,
      code: 'REPO_NOT_SYNCED',
    });
  });

  it('answers 409 while the first sync is still running', async () => {
    seedWorksheet(db);
    recordSync(db, {
      id: RUN_1,
      historyFloor: '2026-10-01T00:00:00Z',
      startedAt: '2026-12-06T11:00:00Z',
      outcome: 'run',
    });
    expect(await problem(`${BASE}/metrics`)).toMatchObject({
      status: 409,
      code: 'RANGE_NOT_SYNCED',
      detail: 'The first sync of fastify/fastify is still running',
    });
  });

  it.each([
    ['from after to', 'from=2026-11-10&to=2026-11-09'],
    ['to in the future', 'to=2026-12-07'],
    ['more than 180 days', 'from=2026-05-01&to=2026-11-30'],
  ])('answers 400 INVALID_RANGE for %s', async (_label, query) => {
    seedSynced();
    expect(await problem(`${BASE}/metrics?${query}`)).toMatchObject({
      status: 400,
      code: 'INVALID_RANGE',
    });
  });

  it.each([
    ['an impossible date', 'from=2026-02-30'],
    ['a date in another format', 'to=11/14/2026'],
    ['an invalid boolean', 'includeBots=yes'],
    ['an unknown parameter', 'foo=1'],
    ['a repeated parameter', 'from=2026-11-01&from=2026-11-02'],
  ])('answers 400 VALIDATION_ERROR for %s', async (_label, query) => {
    seedSynced();
    expect(await problem(`${BASE}/metrics?${query}`)).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('GET leaderboards and trends', () => {
  it('returns leaderboards for the current period only', async () => {
    seedSynced();
    const response = await get(`${BASE}/leaderboards?${WORKSHEET}&limit=2`);
    expect(response.statusCode).toBe(200);
    const { meta, data } = LeaderboardsResponseSchema.parse(response.json());
    expect(meta.previousPeriod).toBeNull();
    expect(data.topAuthors.map((a) => a.login)).toEqual(['alice', 'bob']);
    expect(data.topReviewers[0]).toEqual({
      login: 'alice',
      reviews: 2,
      approvals: 2,
      changesRequested: 0,
      prsReviewed: 2,
    });
  });

  it.each(['0', '51', 'ten'])('rejects limit=%s', async (limit) => {
    seedSynced();
    expect((await get(`${BASE}/leaderboards?limit=${limit}`)).statusCode).toBe(400);
  });

  it('returns weekly trends, needing only the period itself to be synced', async () => {
    seedSynced();
    // The metrics endpoint refuses this range (its previous period is not synced); trends do not.
    const response = await get(`${BASE}/trends?from=2026-11-01&to=2026-11-10`);
    expect(response.statusCode).toBe(200);
    const { data } = TrendsResponseSchema.parse(response.json());
    expect(data.buckets.map((b) => [b.from, b.days, b.partial, b.prsMerged])).toEqual([
      ['2026-11-01', 7, false, 2],
      ['2026-11-08', 3, true, 3],
    ]);
    const early = await problem(`${BASE}/trends?from=2026-09-24&to=2026-10-07`);
    expect(early).toMatchObject({ status: 409, code: 'RANGE_NOT_SYNCED' });
  });
});

describe('GET /api/v1/repos', () => {
  it('lists synced repositories with coverage and the latest sync', async () => {
    expect(RepositoryListResponseSchema.parse((await get('/api/v1/repos')).json())).toEqual({
      repositories: [],
    });
    seedSynced();
    const response = await get('/api/v1/repos');
    expect(RepositoryListResponseSchema.parse(response.json())).toEqual({
      repositories: [
        {
          repo: 'fastify/fastify',
          historyStart: '2026-10-01T00:00:00.000Z',
          completeThrough: '2026-12-01T00:00:00.000Z',
          lastSync: { id: RUN_1, status: 'succeeded', finishedAt: '2026-12-01T00:01:00.000Z' },
        },
      ],
    });
  });
});
