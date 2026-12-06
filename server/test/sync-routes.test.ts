import { ProblemDetailsSchema, SyncRunSchema } from '@engineering-pulse/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { migratedDb } from './db-helpers.js';
import { FakeGitHub, human, json } from './fake-github.js';
import { TEST_SECRETS, testConfig } from './helpers.js';

let app: FastifyInstance | undefined;
let fake: FakeGitHub;

beforeEach(() => {
  fake = new FakeGitHub();
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  fake.pulls = [
    {
      id: 1001,
      number: 1,
      user: human('alice'),
      draft: false,
      created_at: yesterday,
      updated_at: yesterday,
      closed_at: null,
      merged_at: null,
      additions: 1,
      deletions: 1,
    },
  ];
});

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function start(config: Partial<Config> = {}): FastifyInstance {
  app = buildApp({
    config: testConfig({ apiKey: undefined, ...config }),
    db: migratedDb(),
    logger: false,
    fetch: fake.fetch,
  });
  return app;
}

const SYNC_URL = '/api/v1/repos/fastify/fastify/syncs';

async function waitForFinish(server: FastifyInstance, location: string) {
  for (let i = 0; i < 200; i += 1) {
    const response = await server.inject({ method: 'GET', url: location });
    const run = SyncRunSchema.parse(response.json());
    if (run.status !== 'running') return run;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('sync did not finish');
}

describe('POST /api/v1/repos/:owner/:repo/syncs', () => {
  it('starts a sync: 202 with Location, then the run succeeds', async () => {
    const server = start();
    const response = await server.inject({
      method: 'POST',
      url: SYNC_URL,
      payload: { historyDays: 30 },
    });
    expect(response.statusCode).toBe(202);
    const run = SyncRunSchema.parse(response.json());
    expect(run).toMatchObject({ repo: 'fastify/fastify', mode: 'backfill', status: 'running' });
    expect(response.headers.location).toBe(`/api/v1/syncs/${run.id}`);

    const finished = await waitForFinish(server, `/api/v1/syncs/${run.id}`);
    expect(finished).toMatchObject({ status: 'succeeded', error: null, stage: null });
    expect(finished.stats).toMatchObject({ pullRequests: 2, reviewSetsFetched: 1 });
  });

  it('defaults historyDays when there is no body', async () => {
    const server = start();
    const response = await server.inject({ method: 'POST', url: SYNC_URL });
    expect(response.statusCode).toBe(202);
    const run = SyncRunSchema.parse(response.json());
    const days = (Date.now() - Date.parse(run.historyFloor)) / 86_400_000;
    expect(Math.floor(days)).toBe(180);
    await waitForFinish(server, `/api/v1/syncs/${run.id}`);
  });

  it.each([
    ['historyDays below 1', { historyDays: 0 }],
    ['historyDays above 365', { historyDays: 366 }],
    ['unknown fields', { historyDays: 30, token: 'x' }],
  ])('rejects %s with 400', async (_label, payload) => {
    const server = start();
    const response = await server.inject({ method: 'POST', url: SYNC_URL, payload });
    expect(response.statusCode).toBe(400);
    expect(ProblemDetailsSchema.parse(response.json()).code).toBe('VALIDATION_ERROR');
    expect(fake.calls).toHaveLength(0);
  });

  it.each([
    '/api/v1/repos/-bad/fastify/syncs',
    '/api/v1/repos/fastify/..%2F..%2Fusers/syncs',
    '/api/v1/repos/fastify/../syncs',
  ])('rejects invalid owner or repo names: %s', async (url) => {
    const server = start();
    const response = await server.inject({ method: 'POST', url });
    expect([400, 404]).toContain(response.statusCode);
    expect(fake.calls).toHaveLength(0);
  });

  it('requires the API key when one is configured', async () => {
    const server = start({ apiKey: TEST_SECRETS.apiKey });
    const missing = await server.inject({ method: 'POST', url: SYNC_URL });
    expect(missing.statusCode).toBe(401);
    expect(missing.headers['www-authenticate']).toBe('Bearer');
    expect(ProblemDetailsSchema.parse(missing.json()).code).toBe('UNAUTHORIZED');

    const wrong = await server.inject({
      method: 'POST',
      url: SYNC_URL,
      headers: { authorization: 'Bearer nope' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(fake.calls).toHaveLength(0);

    const right = await server.inject({
      method: 'POST',
      url: SYNC_URL,
      headers: { authorization: `Bearer ${TEST_SECRETS.apiKey}` },
    });
    expect(right.statusCode).toBe(202);
    await waitForFinish(server, String(right.headers.location));
  });

  it('enforces the repository allowlist case-insensitively', async () => {
    const server = start({ githubRepoAllowlist: ['other/repo'] });
    const denied = await server.inject({ method: 'POST', url: SYNC_URL });
    expect(denied.statusCode).toBe(403);
    expect(ProblemDetailsSchema.parse(denied.json()).code).toBe('REPO_NOT_ALLOWED');

    await app?.close();
    const allowed = start({ githubRepoAllowlist: ['fastify/fastify'] });
    const response = await allowed.inject({
      method: 'POST',
      url: '/api/v1/repos/Fastify/Fastify/syncs',
    });
    expect(response.statusCode).toBe(202);
    await waitForFinish(allowed, String(response.headers.location));
  });

  it('maps GitHub failures to problem responses', async () => {
    const cases: [() => Response, number, string][] = [
      [() => json({ message: 'Not Found' }, { status: 404 }), 404, 'REPO_NOT_FOUND'],
      [() => json({ message: 'Bad credentials' }, { status: 401 }), 502, 'UPSTREAM_AUTH_FAILED'],
      [
        () =>
          json(
            {},
            {
              status: 403,
              headers: {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
              },
            },
          ),
        503,
        'UPSTREAM_RATE_LIMITED',
      ],
    ];
    for (const [upstream, status, code] of cases) {
      fake = new FakeGitHub();
      fake.override(/./, upstream);
      const server = start();
      const response = await server.inject({ method: 'POST', url: SYNC_URL });
      expect(response.statusCode).toBe(status);
      expect(ProblemDetailsSchema.parse(response.json()).code).toBe(code);
      expect(response.body).not.toContain(TEST_SECRETS.githubToken);
      if (code === 'UPSTREAM_RATE_LIMITED') {
        expect(Number(response.headers['retry-after'])).toBeGreaterThan(3500);
      }
      await app?.close();
    }
  });

  it('refuses private repositories', async () => {
    fake.repo.private = true;
    const server = start();
    const response = await server.inject({ method: 'POST', url: SYNC_URL });
    expect(response.statusCode).toBe(403);
    expect(ProblemDetailsSchema.parse(response.json()).code).toBe('REPO_NOT_PUBLIC');
  });
});

describe('GET /api/v1/syncs/:id', () => {
  it('returns 404 for an unknown run', async () => {
    const server = start();
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/syncs/00000000-0000-4000-8000-000000000000',
    });
    expect(response.statusCode).toBe(404);
    expect(ProblemDetailsSchema.parse(response.json()).code).toBe('SYNC_NOT_FOUND');
  });

  it('returns 400 for an id that is not a UUID', async () => {
    const server = start();
    const response = await server.inject({ method: 'GET', url: '/api/v1/syncs/abc' });
    expect(response.statusCode).toBe(400);
  });

  it('does not require the API key', async () => {
    const server = start({ apiKey: TEST_SECRETS.apiKey });
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/syncs/00000000-0000-4000-8000-000000000000',
    });
    expect(response.statusCode).toBe(404);
  });
});
