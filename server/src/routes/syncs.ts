import {
  RepoParamsSchema,
  StartSyncBodySchema,
  SyncIdParamsSchema,
  type SyncRunResponse,
  SyncRunSchema,
} from '@engineering-pulse/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { SyncRun } from '../db/sync-run-store.js';
import { GitHubError } from '../github/errors.js';
import { RepoNotPublicError, type SyncService } from '../github/sync.js';
import { requireApiKey } from '../http/auth.js';
import { HttpProblem } from '../http/problem.js';
import { costlyRoute, type RateLimits } from '../http/security.js';
import type { ZodTypeProvider } from '../http/zod.js';

export interface SyncRouteOptions {
  readonly syncs: SyncService;
  readonly apiKey: string | undefined;
  /** Lower-cased `owner/repo` names; undefined allows any public repository. */
  readonly allowlist: readonly string[] | undefined;
  readonly rateLimits: RateLimits;
}

export function toSyncRunResponse(run: SyncRun): SyncRunResponse {
  return {
    id: run.id,
    repo: run.repoFullName,
    mode: run.mode,
    status: run.status,
    stage: run.stage,
    historyFloor: run.historyFloor,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    stats: run.stats,
    error: run.errorCode === null ? null : { code: run.errorCode, message: run.errorMessage ?? '' },
  };
}

/** Maps a failure to validate the repository on GitHub to an HTTP problem. */
function startFailure(error: unknown, reply: FastifyReply): unknown {
  if (error instanceof RepoNotPublicError) {
    return new HttpProblem(403, 'REPO_NOT_PUBLIC', error.message);
  }
  if (!(error instanceof GitHubError)) return error;
  switch (error.code) {
    case 'UPSTREAM_NOT_FOUND':
      return new HttpProblem(404, 'REPO_NOT_FOUND', 'Repository not found on GitHub');
    case 'UPSTREAM_RATE_LIMITED': {
      const retryAt = error.details.retryAt;
      if (retryAt) {
        const seconds = Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 1000));
        void reply.header('retry-after', String(seconds));
      }
      return new HttpProblem(503, 'UPSTREAM_RATE_LIMITED', 'GitHub rate limit exceeded');
    }
    case 'UPSTREAM_TIMEOUT':
      return new HttpProblem(504, 'UPSTREAM_TIMEOUT', 'GitHub did not respond in time');
    case 'UPSTREAM_UNAUTHORIZED':
      return new HttpProblem(502, 'UPSTREAM_AUTH_FAILED', "GitHub rejected the server's token");
    default:
      return new HttpProblem(502, 'UPSTREAM_ERROR', 'GitHub request failed');
  }
}

export function registerSyncRoutes(app: FastifyInstance, options: SyncRouteOptions): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.post(
    '/api/v1/repos/:owner/:repo/syncs',
    {
      preHandler: requireApiKey(options.apiKey),
      config: costlyRoute(options.rateLimits),
      schema: {
        params: RepoParamsSchema,
        body: StartSyncBodySchema,
        response: { 202: SyncRunSchema },
      },
    },
    async (request, reply) => {
      const { owner, repo } = request.params;
      const fullName = `${owner}/${repo}`.toLowerCase();
      if (options.allowlist && !options.allowlist.includes(fullName)) {
        throw new HttpProblem(403, 'REPO_NOT_ALLOWED', 'This repository is not in the allowlist');
      }
      let started;
      try {
        started = await options.syncs.start(owner, repo, request.body.historyDays);
      } catch (error) {
        throw startFailure(error, reply);
      }
      return reply
        .status(202)
        .header('location', `/api/v1/syncs/${started.run.id}`)
        .send(toSyncRunResponse(started.run));
    },
  );

  routes.get(
    '/api/v1/syncs/:id',
    { schema: { params: SyncIdParamsSchema, response: { 200: SyncRunSchema } } },
    (request) => {
      const run = options.syncs.get(request.params.id);
      if (run === undefined) {
        throw new HttpProblem(404, 'SYNC_NOT_FOUND', 'No sync run with this id');
      }
      return toSyncRunResponse(run);
    },
  );
}
