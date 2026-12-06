import { HealthResponseSchema } from '@engineering-pulse/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from '../http/zod.js';

export function registerHealthRoutes(app: FastifyInstance): void {
  app
    .withTypeProvider<ZodTypeProvider>()
    .get(
      '/healthz',
      { schema: { response: { 200: HealthResponseSchema } }, logLevel: 'warn' },
      () => ({ status: 'ok' as const }),
    );
}
