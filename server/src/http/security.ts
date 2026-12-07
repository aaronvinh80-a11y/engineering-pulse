import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { HttpProblem } from './problem.js';

/** Requests per minute per client IP. */
export interface RateLimits {
  /** Every route except the health checks. */
  readonly global: number;
  /** Routes that can spend GitHub rate limit or Anthropic budget: syncs and insights. */
  readonly costly: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = { global: 300, costly: 10 };

const WINDOW = '1 minute';

/** Per-route config for a route that can start paid or rate-limited upstream work. */
export const costlyRoute = (limits: RateLimits) =>
  ({ rateLimit: { max: limits.costly, timeWindow: WINDOW } }) as const;

/** Per-route config for liveness and readiness probes, which must never be throttled. */
export const unlimitedRoute = { rateLimit: false } as const;

/**
 * Security headers and rate limits. Register before any route: the rate limiter attaches to
 * routes as they are added.
 *
 * The CSP allows only same-origin scripts, styles, images and requests; the built dashboard has
 * no inline scripts or styles (React sets styles through the CSSOM, which CSP does not block).
 * `upgrade-insecure-requests` and HSTS are left out: the service speaks plain HTTP on localhost,
 * and TLS, if any, belongs to a proxy in front of it.
 */
export function registerSecurity(app: FastifyInstance, limits: RateLimits): void {
  void app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity: false,
  });

  // Keyed by the client IP. Behind a reverse proxy every client shares the proxy's IP, since
  // `trustProxy` is off; see the README's security notes.
  void app.register(fastifyRateLimit, {
    max: limits.global,
    timeWindow: WINDOW,
    errorResponseBuilder: (_request, context) =>
      new HttpProblem(
        429,
        'RATE_LIMITED',
        `Too many requests; retry in ${String(Math.ceil(context.ttl / 1000))} s`,
      ),
  });
}
