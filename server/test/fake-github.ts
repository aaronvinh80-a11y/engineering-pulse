import { createHash } from 'node:crypto';

/** Raw GitHub-shaped records held by the fake. */
export interface RawUser {
  login: string;
  type: string;
}
export interface RawPull {
  id: number;
  number: number;
  user: RawUser | null;
  draft: boolean;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  merged_at: string | null;
  additions: number;
  deletions: number;
}
export interface RawReview {
  id: number;
  user: RawUser | null;
  state: string;
  submitted_at: string | null;
}
export interface RawComment {
  id: number;
  user: RawUser | null;
  created_at: string;
}
export interface RawIssue {
  id: number;
  number: number;
  user: RawUser | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface RecordedCall {
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Record<string, string>;
}

type Override = (call: RecordedCall, signal?: AbortSignal) => Response | Promise<Response>;

export const human = (login: string): RawUser => ({ login, type: 'User' });
export const bot = (login: string): RawUser => ({ login: `${login}[bot]`, type: 'Bot' });

export function json(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

const etagOf = (body: unknown): string =>
  `"${createHash('sha1').update(JSON.stringify(body)).digest('hex')}"`;

/**
 * An in-memory stand-in for the parts of the GitHub REST API the sync uses. It paginates with
 * Link headers (small pages, so tests exercise paging), honours `If-None-Match`, filters and
 * sorts like GitHub, records every call, and lets tests override any path to inject failures.
 */
export class FakeGitHub {
  repo = {
    id: 100,
    name: 'fastify',
    full_name: 'fastify/fastify',
    default_branch: 'main',
    private: false,
    owner: { login: 'fastify' },
  };
  pulls: RawPull[] = [];
  reviews = new Map<number, RawReview[]>();
  comments = new Map<number, RawComment[]>();
  issues: RawIssue[] = [];
  pageSize = 2;
  readonly calls: RecordedCall[] = [];
  private readonly overrides: { pattern: RegExp; handler: Override; remaining: number }[] = [];

  /** Overrides responses for matching paths, `times` times (default: forever). */
  override(pattern: RegExp, handler: Override, times = Number.POSITIVE_INFINITY): void {
    this.overrides.push({ pattern, handler, remaining: times });
  }

  callsTo(pattern: RegExp): RecordedCall[] {
    return this.calls.filter((call) => pattern.test(call.path));
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== 'https://api.github.com') {
      throw new Error(`FakeGitHub refuses ${url.origin}`);
    }
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const call: RecordedCall = { path: url.pathname, query: url.searchParams, headers };
    this.calls.push(call);

    const override = this.overrides.find(
      (entry) => entry.remaining > 0 && entry.pattern.test(url.pathname),
    );
    if (override) {
      override.remaining -= 1;
      return override.handler(call, init?.signal ?? undefined);
    }
    return this.route(call, url);
  };

  private route(call: RecordedCall, url: URL): Response {
    // GitHub treats owner and repository names case-insensitively.
    const base = `/repos/${this.repo.full_name}`.toLowerCase();
    const path = call.path.toLowerCase();
    if (path === base) return json(this.repo);
    if (path === `${base}/pulls`) return this.page(url, this.listPulls(call.query));
    if (path === `${base}/issues`) return this.page(url, this.listIssues(call.query));

    const pull = new RegExp(`^${base}/pulls/(\\d+)$`).exec(path);
    if (pull) {
      const found = this.pulls.find((pr) => pr.number === Number(pull[1]));
      return found ? json(found) : json({ message: 'Not Found' }, { status: 404 });
    }
    const reviews = new RegExp(`^${base}/pulls/(\\d+)/reviews$`).exec(path);
    if (reviews) {
      const number = Number(reviews[1]);
      if (!this.pulls.some((pr) => pr.number === number)) {
        return json({ message: 'Not Found' }, { status: 404 });
      }
      return this.page(url, this.reviews.get(number) ?? [], call.headers['if-none-match']);
    }
    const comments = new RegExp(`^${base}/issues/(\\d+)/comments$`).exec(path);
    if (comments) return this.page(url, this.comments.get(Number(comments[1])) ?? []);

    return json({ message: 'Not Found' }, { status: 404 });
  }

  private listPulls(query: URLSearchParams): RawPull[] {
    const state = query.get('state') ?? 'open';
    const items = this.pulls.filter((pr) =>
      state === 'all' ? true : state === 'open' ? pr.closed_at === null : pr.closed_at !== null,
    );
    if (query.get('sort') === 'updated') {
      const sign = query.get('direction') === 'asc' ? 1 : -1;
      return [...items].sort((a, b) => sign * a.updated_at.localeCompare(b.updated_at));
    }
    return [...items].sort((a, b) => b.number - a.number);
  }

  /** Issues endpoint semantics: PRs are included (with a `pull_request` key). */
  private listIssues(query: URLSearchParams): unknown[] {
    const state = query.get('state') ?? 'open';
    const since = query.get('since');
    const asIssues = [
      ...this.issues.map((issue) => ({ ...issue })),
      ...this.pulls.map((pr) => ({
        id: pr.id + 1_000_000,
        number: pr.number,
        user: pr.user,
        created_at: pr.created_at,
        updated_at: pr.updated_at,
        closed_at: pr.closed_at,
        pull_request: { url: 'https://api.github.com/x' },
      })),
    ];
    return asIssues
      .filter((item) =>
        state === 'all'
          ? true
          : state === 'open'
            ? item.closed_at === null
            : item.closed_at !== null,
      )
      .filter((item) => since === null || Date.parse(item.updated_at) >= Date.parse(since))
      .sort((a, b) => b.number - a.number);
  }

  private page(url: URL, items: readonly unknown[], ifNoneMatch?: string): Response {
    const page = Number(url.searchParams.get('page') ?? '1');
    const slice = items.slice((page - 1) * this.pageSize, page * this.pageSize);
    const etag = etagOf(slice);
    if (ifNoneMatch !== undefined && ifNoneMatch === etag && page === 1) {
      return new Response(null, { status: 304, headers: { etag } });
    }
    const headers: Record<string, string> = { etag, 'x-ratelimit-remaining': '4999' };
    if (page * this.pageSize < items.length) {
      const next = new URL(url);
      next.searchParams.set('page', String(page + 1));
      headers.link = `<${next.toString()}>; rel="next"`;
    }
    return json(slice, { headers });
  }
}
