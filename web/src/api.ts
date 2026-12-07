import {
  InsightResponseSchema,
  LeaderboardsResponseSchema,
  MetricsResponseSchema,
  ProblemDetailsSchema,
  RepositoryListResponseSchema,
  SyncRunSchema,
  TrendsResponseSchema,
} from '@engineering-pulse/shared';
import type { z } from 'zod';
import type { Range } from './lib/range';

/** A failed API call: the problem `code` and `detail` from the server, or a network failure. */
export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
}

/** Fetches JSON and validates it with the shared contract; problem+json becomes an ApiError. */
async function request<S extends z.ZodType>(
  url: string,
  schema: S,
  init: RequestInit = {},
): Promise<z.output<S>> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const problem = ProblemDetailsSchema.safeParse(body);
    throw problem.success
      ? new ApiError(response.status, problem.data.code, problem.data.detail ?? problem.data.title)
      : new ApiError(response.status, 'HTTP_ERROR', `Request failed (${response.status}).`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(response.status, 'BAD_RESPONSE', 'The server sent an unexpected response.');
  }
  return parsed.data;
}

const repoPath = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};

const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

export interface Filters {
  readonly repo: string;
  readonly range: Range;
  readonly includeBots: boolean;
}

const filterQuery = ({ range, includeBots }: Filters, extra: Record<string, string> = {}) =>
  query({ from: range.from, to: range.to, includeBots: String(includeBots), ...extra });

const bearer = (apiKey: string): Record<string, string> =>
  apiKey === '' ? {} : { authorization: `Bearer ${apiKey}` };

export const api = {
  repositories: () => '/api/v1/repos',
  metrics: (f: Filters) => `${repoPath(f.repo)}/metrics?${filterQuery(f)}`,
  leaderboards: (f: Filters) =>
    `${repoPath(f.repo)}/leaderboards?${filterQuery(f, { limit: '10' })}`,
  trends: (f: Filters) => `${repoPath(f.repo)}/trends?${filterQuery(f)}`,
};

export const schemas = {
  repositories: RepositoryListResponseSchema,
  metrics: MetricsResponseSchema,
  leaderboards: LeaderboardsResponseSchema,
  trends: TrendsResponseSchema,
};

export function getJson<S extends z.ZodType>(url: string, schema: S, signal: AbortSignal) {
  return request(url, schema, { signal });
}

export function startSync(repo: string, apiKey: string) {
  return request(`${repoPath(repo)}/syncs`, SyncRunSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(apiKey) },
    body: JSON.stringify({}),
  });
}

export function getSync(id: string) {
  return request(`/api/v1/syncs/${encodeURIComponent(id)}`, SyncRunSchema);
}

export function getInsight(filters: Filters, refresh: boolean, apiKey: string) {
  return request(
    `${repoPath(filters.repo)}/insights?${filterQuery(filters, refresh ? { refresh: 'true' } : {})}`,
    InsightResponseSchema,
    { headers: bearer(apiKey) },
  );
}
