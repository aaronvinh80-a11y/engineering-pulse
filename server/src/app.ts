import type { Database } from 'better-sqlite3';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Config } from './config.js';
import { AnalyticsStore } from './db/analytics-store.js';
import { GitHubStore } from './db/github-store.js';
import { InsightStore } from './db/insight-store.js';
import { SyncRunStore } from './db/sync-run-store.js';
import { GitHubClient } from './github/client.js';
import { SyncService } from './github/sync.js';
import { registerErrorHandlers } from './http/errors.js';
import { generateRequestId, REQUEST_ID_HEADER } from './http/request-id.js';
import { jsonSerializerCompiler, zodValidatorCompiler } from './http/zod.js';
import { AnthropicInsightModel, type InsightModel } from './insights/llm.js';
import { InsightService } from './insights/service.js';
import { loggerOptions } from './logger.js';
import { registerAnalyticsRoutes } from './routes/analytics.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerInsightRoutes } from './routes/insights.js';
import { registerSyncRoutes } from './routes/syncs.js';

const BODY_LIMIT_BYTES = 64 * 1024;

export interface BuildAppOptions {
  readonly config: Config;
  readonly db: Database;
  /** Overrides the logger, e.g. `false` or a stream-backed logger in tests. */
  readonly logger?: FastifyServerOptions['logger'];
  /** Overrides the HTTP client used for GitHub (tests pass a fake). */
  readonly fetch?: typeof fetch;
  /** Overrides the clock (tests pin "today" for period defaults). */
  readonly now?: () => Date;
  /** Overrides the model used for insights (tests pass a fake; `null` means not configured). */
  readonly insightModel?: InsightModel | null;
}

function defaultInsightModel(config: Config): InsightModel | null {
  return config.anthropicApiKey === undefined
    ? null
    : new AnthropicInsightModel(
        config.anthropicApiKey,
        config.anthropicModel,
        config.anthropicEffort,
      );
}

export function buildApp({
  config,
  db,
  logger,
  fetch,
  now = () => new Date(),
  insightModel = defaultInsightModel(config),
}: BuildAppOptions): FastifyInstance {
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

  const github = new GitHubStore(db);
  const runs = new SyncRunStore(db);
  const syncs = new SyncService({
    github,
    runs,
    createClient: () =>
      new GitHubClient({ token: config.githubToken, ...(fetch === undefined ? {} : { fetch }) }),
    logger: app.log,
    now,
  });
  app.addHook('onClose', () => syncs.shutdown());

  registerHealthRoutes(app, db);
  registerSyncRoutes(app, {
    syncs,
    apiKey: config.apiKey,
    allowlist: config.githubRepoAllowlist,
  });
  const analyticsOptions = { github, runs, analytics: new AnalyticsStore(db), now };
  registerAnalyticsRoutes(app, analyticsOptions);
  registerInsightRoutes(app, {
    ...analyticsOptions,
    apiKey: config.apiKey,
    insights:
      insightModel === null
        ? undefined
        : new InsightService({ store: new InsightStore(db), model: insightModel, now }),
  });

  return app;
}
