import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProblemDetailsSchema } from '@engineering-pulse/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app.js';
import type { ZodTypeProvider } from '../src/http/zod.js';
import { loggerOptions } from '../src/logger.js';
import { LATEST_SCHEMA_VERSION } from '../src/db/migrate.js';
import { migratedDb } from './db-helpers.js';
import { captureStream, TEST_SECRETS, testConfig } from './helpers.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function quietApp(): FastifyInstance {
  app = buildApp({ config: testConfig(), db: migratedDb(), logger: false });
  return app;
}

function expectProblem(response: { headers: Record<string, unknown>; json: () => unknown }) {
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  return ProblemDetailsSchema.parse(response.json());
}

describe('GET /healthz', () => {
  it('returns 200 with status ok', async () => {
    const server = quietApp();
    const response = await server.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect(response.json()).toEqual({ status: 'ok' });
  });
});

describe('GET /readyz', () => {
  it('returns 200 when the database is migrated', async () => {
    const server = quietApp();
    const response = await server.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready', schemaVersion: LATEST_SCHEMA_VERSION });
  });

  it('returns 503 when the database schema is not up to date', async () => {
    const db = migratedDb();
    app = buildApp({ config: testConfig(), db, logger: false });
    db.exec('DELETE FROM schema_migrations');
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(expectProblem(response)).toMatchObject({ code: 'NOT_READY' });
  });

  it('returns 503 when the database is unavailable', async () => {
    const db = migratedDb();
    app = buildApp({ config: testConfig(), db, logger: false });
    db.close();
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(expectProblem(response)).toMatchObject({
      code: 'NOT_READY',
      detail: 'Database unavailable',
    });
  });
});

describe('request IDs', () => {
  it('generates an x-request-id when none is sent', async () => {
    const server = quietApp();
    const response = await server.inject({ method: 'GET', url: '/healthz' });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('propagates a valid incoming x-request-id', async () => {
    const server = quietApp();
    const response = await server.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'client-abc.123' },
    });
    expect(response.headers['x-request-id']).toBe('client-abc.123');
  });

  it('replaces an unsafe incoming x-request-id', async () => {
    const server = quietApp();
    const response = await server.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'bad id with spaces <script>' },
    });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('includes the request ID in problem responses', async () => {
    const server = quietApp();
    const response = await server.inject({
      method: 'GET',
      url: '/nope',
      headers: { 'x-request-id': 'trace-1' },
    });
    expect(expectProblem(response).requestId).toBe('trace-1');
  });
});

describe('error handling', () => {
  it('returns 404 problem+json for unknown routes', async () => {
    const server = quietApp();
    const response = await server.inject({ method: 'GET', url: '/does-not-exist?x=1' });
    expect(response.statusCode).toBe(404);
    const problem = expectProblem(response);
    expect(problem).toMatchObject({ status: 404, code: 'NOT_FOUND', title: 'Not Found' });
    expect(problem.detail).toBe('No route for GET /does-not-exist');
  });

  it('returns 500 problem+json without stack or internal message', async () => {
    const server = quietApp();
    server.get('/boom', () => {
      throw new Error('database password is hunter2');
    });
    const response = await server.inject({ method: 'GET', url: '/boom' });
    expect(response.statusCode).toBe(500);
    const problem = expectProblem(response);
    expect(problem).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    expect(response.body).not.toContain('hunter2');
    expect(response.body).not.toContain('stack');
    expect(response.body).not.toContain('at ');
  });

  it('returns 400 problem+json listing invalid fields', async () => {
    const server = quietApp();
    server.withTypeProvider<ZodTypeProvider>().post(
      '/echo/:id',
      {
        schema: {
          params: z.object({ id: z.coerce.number().int().positive() }),
        },
      },
      (request) => ({ id: request.params.id }),
    );
    server.withTypeProvider<ZodTypeProvider>().get(
      '/search',
      {
        schema: {
          querystring: z.object({ from: z.iso.date(), limit: z.coerce.number().int().max(50) }),
        },
      },
      (request) => request.query,
    );

    const badParams = await server.inject({ method: 'POST', url: '/echo/abc' });
    expect(badParams.statusCode).toBe(400);
    expect(expectProblem(badParams)).toMatchObject({
      code: 'VALIDATION_ERROR',
      errors: [{ location: 'params', path: 'id' }],
    });

    const badQuery = await server.inject({ method: 'GET', url: '/search?from=yesterday&limit=99' });
    expect(badQuery.statusCode).toBe(400);
    const problem = expectProblem(badQuery);
    expect(problem.errors?.map((issue) => `${issue.location}:${issue.path}`).sort()).toEqual([
      'querystring:from',
      'querystring:limit',
    ]);

    const ok = await server.inject({ method: 'GET', url: '/search?from=2026-11-01&limit=10' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ from: '2026-11-01', limit: 10 });
  });

  it('returns 400 problem+json for malformed JSON bodies', async () => {
    const server = quietApp();
    server.post('/json', () => ({ ok: true }));
    const response = await server.inject({
      method: 'POST',
      url: '/json',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken":',
    });
    expect(response.statusCode).toBe(400);
    expect(expectProblem(response).code).toBe('BAD_REQUEST');
  });

  it('returns 413 problem+json for oversized bodies', async () => {
    const server = quietApp();
    server.post('/json', () => ({ ok: true }));
    const response = await server.inject({
      method: 'POST',
      url: '/json',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ data: 'x'.repeat(70 * 1024) }),
    });
    expect(response.statusCode).toBe(413);
    expect(expectProblem(response).code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('logging', () => {
  it('redacts authorization headers and configured secrets', async () => {
    const capture = captureStream();
    app = buildApp({
      config: testConfig(),
      db: migratedDb(),
      logger: { ...loggerOptions('info'), stream: capture.stream },
    });
    app.log.info(
      {
        req: { headers: { authorization: `Bearer ${TEST_SECRETS.apiKey}` } },
        config: testConfig(),
      },
      'probe',
    );
    app.log.info(testConfig(), 'top-level config');
    await app.inject({
      method: 'GET',
      url: '/nope',
      headers: { authorization: `Bearer ${TEST_SECRETS.apiKey}` },
    });

    const output = capture.lines().join('\n');
    expect(output).toContain('[Redacted]');
    for (const secret of Object.values(TEST_SECRETS)) {
      expect(output).not.toContain(secret);
    }
  });

  it('logs request IDs under requestId', async () => {
    const capture = captureStream();
    app = buildApp({
      config: testConfig(),
      db: migratedDb(),
      logger: { ...loggerOptions('info'), stream: capture.stream },
    });
    await app.inject({ method: 'GET', url: '/nope', headers: { 'x-request-id': 'log-trace-7' } });
    const entries = capture
      .lines()
      .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
    expect(entries.some((entry) => entry.requestId === 'log-trace-7')).toBe(true);
  });
});

describe('dashboard static files', () => {
  function webApp(): FastifyInstance {
    const root = mkdtempSync(join(tmpdir(), 'pulse-web-'));
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Pulse</title>');
    writeFileSync(join(root, 'assets', 'app-abc123.js'), 'console.log(1);');
    app = buildApp({ config: testConfig(), db: migratedDb(), logger: false, webRoot: root });
    return app;
  }

  it('serves index.html at / with revalidation and hashed assets as immutable', async () => {
    const server = webApp();
    const index = await server.inject({ method: 'GET', url: '/' });
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toMatch(/^text\/html/);
    expect(index.headers['cache-control']).toBe('no-cache');
    const asset = await server.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('keeps unknown paths, including API paths, as problem+json 404s', async () => {
    const server = webApp();
    for (const url of ['/missing.js', '/api/v1/nope', '/assets/../../etc/passwd']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(404);
      expectProblem(response);
    }
  });

  it('serves nothing at / when the dashboard is not built', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pulse-web-empty-'));
    app = buildApp({ config: testConfig(), db: migratedDb(), logger: false, webRoot: root });
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(404);
    expectProblem(response);
  });
});
