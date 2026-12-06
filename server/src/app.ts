import type { Database } from 'better-sqlite3';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Config } from './config.js';
import { registerErrorHandlers } from './http/errors.js';
import { generateRequestId, REQUEST_ID_HEADER } from './http/request-id.js';
import { jsonSerializerCompiler, zodValidatorCompiler } from './http/zod.js';
import { loggerOptions } from './logger.js';
import { registerHealthRoutes } from './routes/health.js';

const BODY_LIMIT_BYTES = 64 * 1024;

export interface BuildAppOptions {
  readonly config: Config;
  readonly db: Database;
  /** Overrides the logger, e.g. `false` or a stream-backed logger in tests. */
  readonly logger?: FastifyServerOptions['logger'];
}

export function buildApp({ config, db, logger }: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: logger ?? loggerOptions(config.logLevel),
    genReqId: generateRequestId,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    bodyLimit: BODY_LIMIT_BYTES,
    return503OnClosing: true,
  });

  app.setValidatorCompiler(zodValidatorCompiler);
  app.setSerializerCompiler(jsonSerializerCompiler);
  app.addHook('onRequest', async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
  });
  registerErrorHandlers(app);

  registerHealthRoutes(app, db);

  return app;
}
