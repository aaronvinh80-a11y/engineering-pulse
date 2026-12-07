import { HealthResponseSchema, ReadinessResponseSchema } from '@engineering-pulse/shared';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { currentSchemaVersion, LATEST_SCHEMA_VERSION } from '../db/migrate.js';
import { HttpProblem } from '../http/problem.js';
import { unlimitedRoute } from '../http/security.js';
import type { ZodTypeProvider } from '../http/zod.js';

/** Liveness: the process is up. Readiness: the database answers and is fully migrated. */
export function registerHealthRoutes(app: FastifyInstance, db: Database): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.get(
    '/healthz',
    {
      schema: { response: { 200: HealthResponseSchema } },
      logLevel: 'warn',
      config: unlimitedRoute,
    },
    () => ({ status: 'ok' as const }),
  );

  routes.get(
    '/readyz',
    {
      schema: { response: { 200: ReadinessResponseSchema } },
      logLevel: 'warn',
      config: unlimitedRoute,
    },
    (request) => {
      let schemaVersion: number;
      try {
        schemaVersion = currentSchemaVersion(db);
      } catch (error) {
        request.log.warn({ err: error }, 'readiness check failed: database unavailable');
        throw new HttpProblem(503, 'NOT_READY', 'Database unavailable');
      }
      if (schemaVersion !== LATEST_SCHEMA_VERSION) {
        throw new HttpProblem(503, 'NOT_READY', 'Database schema is not up to date');
      }
      return { status: 'ready' as const, schemaVersion };
    },
  );
}
