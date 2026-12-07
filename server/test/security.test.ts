// Mocked: app.inject only; no network.
import { ProblemDetailsSchema } from '@engineering-pulse/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { RateLimits } from '../src/http/security.js';
import { migratedDb } from './db-helpers.js';
import { testConfig } from './helpers.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function securedApp(rateLimits?: RateLimits): FastifyInstance {
  app = buildApp({
    config: testConfig(),
    db: migratedDb(),
    logger: false,
    insightModel: null,
    ...(rateLimits === undefined ? {} : { rateLimits }),
  });
  return app;
}

describe('security headers', () => {
  it('sends a same-origin CSP and helmet headers, also on errors', async () => {
    const server = securedApp();
    for (const url of ['/healthz', '/api/v1/repos', '/api/v1/nope']) {
      const response = await server.inject({ method: 'GET', url });
      const csp = String(response.headers['content-security-policy']);
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain('unsafe-inline');
      expect(csp).not.toContain('upgrade-insecure-requests');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['strict-transport-security']).toBeUndefined();
    }
  });

  it('sends no CORS headers: the API is same-origin only', async () => {
    const server = securedApp();
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/repos',
      headers: { origin: 'https://evil.example' },
    });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('rate limits', () => {
  const insights = '/api/v1/repos/fastify/fastify/insights';

  it('answers 429 problem+json with Retry-After once a costly route is over its limit', async () => {
    const server = securedApp({ global: 100, costly: 2 });
    for (let i = 0; i < 2; i++) {
      const response = await server.inject({ method: 'GET', url: insights });
      expect(response.statusCode).toBe(503); // LLM_NOT_CONFIGURED: the request got through
    }
    const limited = await server.inject({ method: 'GET', url: insights });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(ProblemDetailsSchema.parse(limited.json())).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Other routes keep their own, larger budget.
    expect((await server.inject({ method: 'GET', url: '/api/v1/repos' })).statusCode).toBe(200);
  });

  it('limits starting syncs as a costly route', async () => {
    const server = securedApp({ global: 100, costly: 1 });
    const post = () =>
      server.inject({
        method: 'POST',
        url: '/api/v1/repos/fastify/fastify/syncs',
        // An invalid body is rejected after the rate limiter has counted the request.
        payload: { historyDays: 0 },
      });
    expect((await post()).statusCode).toBe(400);
    expect((await post()).statusCode).toBe(429);
  });

  it('applies the global limit to ordinary routes', async () => {
    const server = securedApp({ global: 2, costly: 1 });
    expect((await server.inject({ method: 'GET', url: '/api/v1/repos' })).statusCode).toBe(200);
    expect((await server.inject({ method: 'GET', url: '/api/v1/repos' })).statusCode).toBe(200);
    expect((await server.inject({ method: 'GET', url: '/api/v1/repos' })).statusCode).toBe(429);
  });

  it('never limits the health checks', async () => {
    const server = securedApp({ global: 1, costly: 1 });
    for (let i = 0; i < 5; i++) {
      expect((await server.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      expect((await server.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    }
  });
});
