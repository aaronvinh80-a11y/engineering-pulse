import { GitHubError } from './errors.js';

/** The only origin this service ever talks to. Requests are built from path segments. */
export const GITHUB_API_ORIGIN = 'https://api.github.com';
const API_VERSION = '2022-11-28';

export type QueryValue = string | number;

/**
 * Builds an API URL from raw path segments, each URL-encoded, on the fixed GitHub origin.
 * `.` and `..` survive encoding and would be resolved as path traversal, so they are refused.
 */
export function apiUrl(
  segments: readonly (string | number)[],
  query: Readonly<Record<string, QueryValue>> = {},
): URL {
  const path = segments
    .map((segment) => {
      const text = String(segment);
      if (text === '' || text === '.' || text === '..') {
        throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'Invalid GitHub API path segment');
      }
      return encodeURIComponent(text);
    })
    .join('/');
  const url = new URL(`/${path}`, GITHUB_API_ORIGIN);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, String(value));
  }
  return url;
}

/**
 * Extracts the `rel="next"` URL from a Link header. Links that leave the GitHub API origin are
 * rejected, so a malicious or broken response can never redirect our token elsewhere (SSRF).
 */
export function nextPageUrl(linkHeader: string | null): URL | null {
  if (linkHeader === null) return null;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1] === undefined) continue;
    let url: URL;
    try {
      url = new URL(match[1]);
    } catch {
      throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'GitHub returned a malformed pagination link');
    }
    if (url.origin !== GITHUB_API_ORIGIN) {
      throw new GitHubError(
        'UPSTREAM_BAD_RESPONSE',
        'GitHub pagination link points outside the GitHub API',
      );
    }
    return url;
  }
  return null;
}

export type GitHubResponse =
  | {
      readonly notModified: false;
      readonly body: unknown;
      readonly etag: string | null;
      readonly next: URL | null;
    }
  | { readonly notModified: true };

export interface GitHubClientStats {
  readonly requests: number;
  readonly notModified: number;
  readonly rateLimitRemaining: number | null;
}

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface GitHubClientOptions {
  readonly token: string;
  readonly fetch?: typeof fetch;
  readonly sleep?: Sleep;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  /** Longest wait for a rate-limit reset before giving up with UPSTREAM_RATE_LIMITED. */
  readonly maxRateLimitWaitMs?: number;
}

const defaultSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new GitHubError('ABORTED', 'Request aborted'));
      },
      { once: true },
    );
  });

const SECONDARY_LIMIT_DEFAULT_WAIT_MS = 60_000;

/**
 * Minimal GitHub REST client: bearer auth, per-request timeout, bounded retries with
 * exponential backoff on network errors and 5xx, rate-limit aware waits, conditional
 * requests (ETag), and origin-checked pagination. Counts requests for sync statistics.
 */
export class GitHubClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: Sleep;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly maxRateLimitWaitMs: number;
  private requests = 0;
  private notModified = 0;
  private rateLimitRemaining: number | null = null;

  constructor(private readonly options: GitHubClientOptions) {
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? 60_000;
  }

  stats(): GitHubClientStats {
    return {
      requests: this.requests,
      notModified: this.notModified,
      rateLimitRemaining: this.rateLimitRemaining,
    };
  }

  async get(
    url: URL,
    options: { readonly etag?: string | null; readonly signal?: AbortSignal } = {},
  ): Promise<GitHubResponse> {
    if (url.origin !== GITHUB_API_ORIGIN) {
      throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'Refusing to call a non-GitHub URL');
    }
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${this.options.token}`,
      'user-agent': 'engineering-pulse',
      'x-github-api-version': API_VERSION,
    };
    if (options.etag) headers['if-none-match'] = options.etag;

    for (let attempt = 1; ; attempt += 1) {
      if (options.signal?.aborted) throw new GitHubError('ABORTED', 'Request aborted');

      let response: Response;
      try {
        this.requests += 1;
        const timeout = AbortSignal.timeout(this.timeoutMs);
        const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
        response = await this.fetchFn(url, { headers, signal });
      } catch (error) {
        if (options.signal?.aborted) throw new GitHubError('ABORTED', 'Request aborted');
        const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
        if (attempt < this.maxAttempts) {
          await this.sleep(this.backoffMs(attempt), options.signal);
          continue;
        }
        throw timedOut
          ? new GitHubError('UPSTREAM_TIMEOUT', 'GitHub did not respond in time')
          : new GitHubError('UPSTREAM_UNAVAILABLE', 'Could not reach GitHub');
      }

      this.recordRateLimit(response.headers);

      if (response.status === 304) {
        this.notModified += 1;
        return { notModified: true };
      }
      if (response.ok) {
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'GitHub returned invalid JSON');
        }
        return {
          notModified: false,
          body,
          etag: response.headers.get('etag'),
          next: nextPageUrl(response.headers.get('link')),
        };
      }

      await response.body?.cancel();
      const waitMs = this.rateLimitWaitMs(response);
      if (waitMs !== null) {
        const retryAt = new Date(this.now() + waitMs);
        if (waitMs > this.maxRateLimitWaitMs || attempt >= this.maxAttempts) {
          throw new GitHubError('UPSTREAM_RATE_LIMITED', 'GitHub rate limit exceeded', {
            status: response.status,
            retryAt,
          });
        }
        await this.sleep(waitMs, options.signal);
        continue;
      }
      if (response.status >= 500 && attempt < this.maxAttempts) {
        await this.sleep(this.backoffMs(attempt), options.signal);
        continue;
      }
      throw errorForStatus(response.status);
    }
  }

  /** Yields each page's body, following origin-checked `next` links. */
  async *paginate(url: URL, signal?: AbortSignal): AsyncGenerator<unknown, void, undefined> {
    let next: URL | null = url;
    while (next !== null) {
      const response = await this.get(next, signal === undefined ? {} : { signal });
      if (response.notModified) return;
      yield response.body;
      next = response.next;
    }
  }

  private backoffMs(attempt: number): number {
    return Math.min(8_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
  }

  /** Returns how long to wait if the response is a rate limit, otherwise null. */
  private rateLimitWaitMs(response: Response): number | null {
    if (response.status !== 403 && response.status !== 429) return null;
    const retryAfter = Number(response.headers.get('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
    if (response.headers.get('x-ratelimit-remaining') === '0') {
      const resetSeconds = Number(response.headers.get('x-ratelimit-reset'));
      if (Number.isFinite(resetSeconds) && resetSeconds > 0) {
        return Math.max(0, resetSeconds * 1000 - this.now()) + 1000;
      }
    }
    // GitHub documents that secondary limits without headers need at least a minute.
    return response.status === 429 ? SECONDARY_LIMIT_DEFAULT_WAIT_MS : null;
  }

  private recordRateLimit(headers: Headers): void {
    const remaining = headers.get('x-ratelimit-remaining');
    if (remaining !== null && Number.isFinite(Number(remaining))) {
      this.rateLimitRemaining = Number(remaining);
    }
  }
}

function errorForStatus(status: number): GitHubError {
  switch (status) {
    case 401:
      return new GitHubError('UPSTREAM_UNAUTHORIZED', 'GitHub rejected the configured token', {
        status,
      });
    case 403:
      return new GitHubError('UPSTREAM_FORBIDDEN', 'GitHub denied access', { status });
    case 404:
      return new GitHubError('UPSTREAM_NOT_FOUND', 'Not found on GitHub', { status });
    default:
      return status >= 500
        ? new GitHubError('UPSTREAM_UNAVAILABLE', `GitHub returned ${status}`, { status })
        : new GitHubError('UPSTREAM_ERROR', `GitHub returned ${status}`, { status });
  }
}
