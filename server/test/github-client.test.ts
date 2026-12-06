import { describe, expect, it } from 'vitest';
import { apiUrl, GitHubClient, nextPageUrl } from '../src/github/client.js';
import { GitHubError } from '../src/github/errors.js';
import { FakeGitHub, json } from './fake-github.js';
import { TEST_SECRETS } from './helpers.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');

function setup(options: { maxAttempts?: number; maxRateLimitWaitMs?: number } = {}) {
  const fake = new FakeGitHub();
  const sleeps: number[] = [];
  const client = new GitHubClient({
    token: TEST_SECRETS.githubToken,
    fetch: fake.fetch,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    now: () => NOW,
    ...options,
  });
  return { fake, client, sleeps };
}

async function caught(promise: Promise<unknown>): Promise<GitHubError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GitHubError);
    return error as GitHubError;
  }
  throw new Error('expected a GitHubError');
}

const repoUrl = apiUrl(['repos', 'fastify', 'fastify']);

describe('apiUrl', () => {
  it('builds URLs on the GitHub origin and encodes every segment', () => {
    expect(apiUrl(['repos', 'a/b', 'c d', '?x#y'], { per_page: 100 }).toString()).toBe(
      'https://api.github.com/repos/a%2Fb/c%20d/%3Fx%23y?per_page=100',
    );
    expect(apiUrl(['repos', '@evil.com']).origin).toBe('https://api.github.com');
  });

  it('refuses path traversal and empty segments', () => {
    for (const segment of ['..', '.', '']) {
      expect(() => apiUrl(['repos', 'fastify', segment, 'pulls'])).toThrow(/path segment/);
    }
  });
});

describe('nextPageUrl', () => {
  it('returns the next link, or null when there is none', () => {
    const header =
      '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"';
    expect(nextPageUrl(header)?.toString()).toBe('https://api.github.com/x?page=2');
    expect(nextPageUrl('<https://api.github.com/x?page=1>; rel="prev"')).toBeNull();
    expect(nextPageUrl(null)).toBeNull();
  });

  it('rejects links that leave the GitHub API origin', () => {
    for (const link of [
      '<https://evil.example/steal>; rel="next"',
      '<http://api.github.com/x>; rel="next"',
      '<https://api.github.com.evil.example/x>; rel="next"',
    ]) {
      expect(() => nextPageUrl(link)).toThrow(/outside the GitHub API/);
    }
  });
});

describe('GitHubClient.get', () => {
  it('sends auth, version and conditional headers', async () => {
    const { fake, client } = setup();
    await client.get(repoUrl, { etag: '"abc"' });
    expect(fake.calls[0]?.headers).toMatchObject({
      authorization: `Bearer ${TEST_SECRETS.githubToken}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'if-none-match': '"abc"',
    });
  });

  it('refuses URLs outside the GitHub API', async () => {
    const { client, fake } = setup();
    const error = await caught(client.get(new URL('https://evil.example/repos')));
    expect(error.code).toBe('UPSTREAM_BAD_RESPONSE');
    expect(fake.calls).toHaveLength(0);
  });

  it('reports 304 Not Modified and counts it', async () => {
    const { fake, client } = setup();
    fake.override(/./, () => new Response(null, { status: 304 }));
    expect(await client.get(repoUrl, { etag: '"x"' })).toEqual({ notModified: true });
    expect(client.stats()).toMatchObject({ requests: 1, notModified: 1 });
  });

  it('retries 5xx with backoff, then succeeds', async () => {
    const { fake, client, sleeps } = setup();
    fake.override(/./, () => json({ message: 'oops' }, { status: 502 }), 2);
    const response = await client.get(repoUrl);
    expect(response.notModified).toBe(false);
    expect(fake.calls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[1]).toBeGreaterThan(sleeps[0] ?? 0);
  });

  it('gives up after the attempt limit', async () => {
    const { fake, client } = setup({ maxAttempts: 3 });
    fake.override(/./, () => json({}, { status: 503 }));
    expect((await caught(client.get(repoUrl))).code).toBe('UPSTREAM_UNAVAILABLE');
    expect(fake.calls).toHaveLength(3);
  });

  it('retries network errors and reports timeouts', async () => {
    const { fake, client } = setup({ maxAttempts: 2 });
    fake.override(/./, () => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    expect((await caught(client.get(repoUrl))).code).toBe('UPSTREAM_TIMEOUT');
    expect(fake.calls).toHaveLength(2);
  });

  it('waits for a primary rate-limit reset when it is near', async () => {
    const { fake, client, sleeps } = setup();
    const resetSeconds = Math.floor(NOW / 1000) + 10;
    fake.override(
      /./,
      () =>
        json(
          { message: 'API rate limit exceeded' },
          {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetSeconds) },
          },
        ),
      1,
    );
    await client.get(repoUrl);
    expect(sleeps).toEqual([11_000]);
  });

  it('fails with retry time when the reset is too far away', async () => {
    const { fake, client, sleeps } = setup({ maxRateLimitWaitMs: 60_000 });
    const resetSeconds = Math.floor(NOW / 1000) + 3600;
    fake.override(/./, () =>
      json(
        {},
        {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetSeconds) },
        },
      ),
    );
    const error = await caught(client.get(repoUrl));
    expect(error.code).toBe('UPSTREAM_RATE_LIMITED');
    expect(error.details.retryAt?.getTime()).toBe(resetSeconds * 1000 + 1000);
    expect(sleeps).toEqual([]);
  });

  it('honours retry-after on secondary rate limits', async () => {
    const { fake, client, sleeps } = setup();
    fake.override(/./, () => json({}, { status: 429, headers: { 'retry-after': '7' } }), 1);
    await client.get(repoUrl);
    expect(sleeps).toEqual([7000]);
  });

  it('maps other statuses to codes without retrying', async () => {
    const cases: [number, string][] = [
      [401, 'UPSTREAM_UNAUTHORIZED'],
      [403, 'UPSTREAM_FORBIDDEN'],
      [404, 'UPSTREAM_NOT_FOUND'],
      [422, 'UPSTREAM_ERROR'],
    ];
    for (const [status, code] of cases) {
      const { fake, client } = setup();
      fake.override(/./, () => json({ message: 'no' }, { status }));
      const error = await caught(client.get(repoUrl));
      expect(error.code).toBe(code);
      expect(fake.calls).toHaveLength(1);
      expect(error.message).not.toContain(TEST_SECRETS.githubToken);
    }
  });

  it('rejects invalid JSON bodies', async () => {
    const { fake, client } = setup();
    fake.override(/./, () => new Response('<html>', { status: 200 }));
    expect((await caught(client.get(repoUrl))).code).toBe('UPSTREAM_BAD_RESPONSE');
  });

  it('stops when aborted', async () => {
    const { client } = setup();
    const controller = new AbortController();
    controller.abort();
    expect((await caught(client.get(repoUrl, { signal: controller.signal }))).code).toBe('ABORTED');
  });
});

describe('GitHubClient.paginate', () => {
  it('follows next links until the last page', async () => {
    const { fake, client } = setup();
    fake.pageSize = 2;
    fake.comments.set(
      1,
      [1, 2, 3, 4, 5].map((id) => ({ id, user: null, created_at: '2026-11-01T00:00:00Z' })),
    );
    const pages: unknown[] = [];
    for await (const page of client.paginate(
      apiUrl(['repos', 'fastify', 'fastify', 'issues', 1, 'comments']),
    )) {
      pages.push(page);
    }
    expect(pages.map((page) => (page as unknown[]).length)).toEqual([2, 2, 1]);
    expect(client.stats().requests).toBe(3);
  });

  it('stops with an error when a next link points elsewhere', async () => {
    const { fake, client } = setup();
    fake.override(/./, () =>
      json([], { headers: { link: '<https://evil.example/page2>; rel="next"' } }),
    );
    const consume = async () => {
      const pages: unknown[] = [];
      for await (const page of client.paginate(repoUrl)) pages.push(page);
      return pages;
    };
    expect((await caught(consume())).code).toBe('UPSTREAM_BAD_RESPONSE');
    expect(fake.calls).toHaveLength(1);
  });
});
