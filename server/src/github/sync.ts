import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { GitHubStore, PullRequestSyncState, RepositoryRecord } from '../db/github-store.js';
import type { SyncMode, SyncRun, SyncRunStore } from '../db/sync-run-store.js';
import { forEachWithConcurrency } from '../lib/concurrency.js';
import { type IsoTimestamp, toIsoTimestamp } from '../time.js';
import { apiUrl, type GitHubClient } from './client.js';
import { GitHubError } from './errors.js';
import {
  parseComments,
  parseIssues,
  parsePullRequests,
  parseReviews,
  PullRequestSizeSchema,
  RepositorySchema,
  toRepositoryRecord,
} from './schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Re-read the "changed since" lists a little before the last checkpoint (clock skew, page shifts). */
const CURSOR_OVERLAP_MS = 5 * 60 * 1000;
/** Safety net: reviews of PRs closed this recently are refetched even if `updated_at` did not move. */
const RECENTLY_CLOSED_MS = 7 * DAY_MS;
const PER_PR_CONCURRENCY = 4;
const PAGE_SIZE = 100;

export class RepoNotPublicError extends Error {
  override readonly name = 'RepoNotPublicError';
}

export interface SyncStats {
  requests: number;
  notModified: number;
  pullRequests: number;
  issues: number;
  reviewSetsFetched: number;
  commentSetsFetched: number;
  sizesFetched: number;
  rejectedRecords: number;
  missingUpstream: number;
  rateLimitRemaining: number;
}

export interface SyncServiceOptions {
  readonly github: GitHubStore;
  readonly runs: SyncRunStore;
  /** A fresh client per run, so request counts are per run. */
  readonly createClient: () => GitHubClient;
  readonly logger: FastifyBaseLogger;
  readonly now?: () => Date;
}

interface RunContext {
  readonly run: SyncRun;
  readonly repo: RepositoryRecord;
  /** Lists are read down to this `updated_at`. */
  readonly listFloor: IsoTimestamp;
  readonly client: GitHubClient;
  readonly stats: SyncStats;
  readonly signal: AbortSignal;
}

export interface StartedSync {
  readonly run: SyncRun;
  /** Settles when the background job finishes; never rejects. */
  readonly done: Promise<void>;
}

const startOfUtcDay = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

/**
 * Syncs one repository's PRs, reviews, PR comments (metadata only) and issues into SQLite.
 *
 * Correctness rules (PLAN.md §5):
 * - every write is an idempotent upsert, so retries and overlaps are harmless;
 * - coverage checkpoints move only after every stage succeeded (`SyncRunStore.succeed`);
 * - a failed or interrupted run leaves coverage unchanged, so the next run repeats the work.
 */
export class SyncService {
  private readonly now: () => Date;
  private readonly active = new Map<string, Promise<void>>();
  private readonly abort = new AbortController();

  constructor(private readonly options: SyncServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  get(id: string): SyncRun | undefined {
    return this.options.runs.get(id);
  }

  /**
   * Validates the repository on GitHub, then starts a background sync, or returns the run
   * already in progress for that repository.
   */
  async start(owner: string, name: string, historyDays: number): Promise<StartedSync> {
    const fullName = `${owner}/${name}`;
    const lockKey = fullName.toLowerCase();
    const inProgress = this.runningSync(fullName, lockKey);
    if (inProgress) return inProgress;

    const client = this.options.createClient();
    const response = await client.get(apiUrl(['repos', owner, name]), {
      signal: this.abort.signal,
    });
    if (response.notModified) {
      throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'Unexpected 304 for repository metadata');
    }
    const parsed = RepositorySchema.safeParse(response.body);
    if (!parsed.success) {
      throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'GitHub returned unexpected repository data');
    }
    if (parsed.data.private) {
      throw new RepoNotPublicError('Only public repositories can be synced');
    }

    // Re-check: another request may have started a sync while we awaited GitHub.
    const raced = this.runningSync(fullName, lockKey);
    if (raced) return raced;

    const repo = toRepositoryRecord(parsed.data);
    this.options.github.upsertRepository(repo);

    const startedAt = toIsoTimestamp(this.now());
    const requestedFloor = toIsoTimestamp(
      new Date(startOfUtcDay(this.now()).getTime() - historyDays * DAY_MS),
    );
    const coverage = this.options.github.findRepository(repo.fullName);
    const { mode, historyFloor, listFloor } = planSync(coverage, requestedFloor);

    const run = this.options.runs.start({
      id: randomUUID(),
      repoFullName: repo.fullName,
      mode,
      historyFloor,
      startedAt,
    });
    const done = this.execute({
      run,
      repo,
      listFloor,
      client,
      stats: emptyStats(),
      signal: this.abort.signal,
    }).finally(() => this.active.delete(lockKey));
    this.active.set(lockKey, done);
    return { run, done };
  }

  /** Stops running syncs (they are recorded as interrupted) and waits for them to settle. */
  async shutdown(): Promise<void> {
    this.abort.abort();
    await Promise.allSettled(this.active.values());
  }

  private runningSync(fullName: string, lockKey: string): StartedSync | undefined {
    const done = this.active.get(lockKey);
    const run = this.options.runs.findRunning(fullName);
    return done && run ? { run, done } : undefined;
  }

  private async execute(ctx: RunContext): Promise<void> {
    const log = this.options.logger.child({ syncId: ctx.run.id, repo: ctx.repo.fullName });
    log.info({ mode: ctx.run.mode, listFloor: ctx.listFloor }, 'sync started');
    try {
      await this.stage(ctx, 'pull_requests', () => this.syncPullRequests(ctx));
      await this.stage(ctx, 'open_pull_requests', () => this.syncOpenPullRequests(ctx));
      await this.stage(ctx, 'issues', () => this.syncIssues(ctx));
      await this.stage(ctx, 'open_issues', () => this.syncOpenIssues(ctx));
      await this.stage(ctx, 'pull_request_details', () => this.syncPullRequestDetails(ctx));
      await this.stage(ctx, 'pull_request_comments', () => this.syncPullRequestComments(ctx));
      this.options.runs.succeed(ctx.run.id, toIsoTimestamp(this.now()), this.snapshot(ctx));
      log.info({ stats: this.snapshot(ctx) }, 'sync succeeded');
    } catch (error) {
      const failure = describeFailure(error);
      if (failure.code === 'INTERNAL_ERROR') {
        log.error({ err: error }, 'sync failed unexpectedly');
      } else {
        log.warn({ code: failure.code }, 'sync failed');
      }
      try {
        this.options.runs.fail(ctx.run.id, {
          at: toIsoTimestamp(this.now()),
          ...failure,
          stats: this.snapshot(ctx),
        });
      } catch (recordError) {
        log.error({ err: recordError }, 'could not record sync failure');
      }
    }
  }

  private async stage(ctx: RunContext, name: string, work: () => Promise<void>): Promise<void> {
    this.options.runs.setStage(ctx.run.id, name, this.snapshot(ctx));
    await work();
  }

  private snapshot(ctx: RunContext): Record<string, number> {
    const client = ctx.client.stats();
    return {
      ...ctx.stats,
      requests: client.requests,
      notModified: client.notModified,
      rateLimitRemaining: client.rateLimitRemaining ?? -1,
    };
  }

  /** PRs changed since the list floor, newest first; stops at the first page that reaches it. */
  private async syncPullRequests(ctx: RunContext): Promise<void> {
    const url = apiUrl(['repos', ctx.repo.owner, ctx.repo.name, 'pulls'], {
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: PAGE_SIZE,
    });
    for await (const body of ctx.client.paginate(url, ctx.signal)) {
      const page = parsePullRequests(body, ctx.repo.id);
      ctx.stats.rejectedRecords += page.rejected;
      const recent = page.records.filter((pr) => pr.updatedAt >= ctx.listFloor);
      this.options.github.upsertPullRequests(recent);
      ctx.stats.pullRequests += recent.length;
      if (recent.length < page.records.length) break;
    }
  }

  /** All open PRs, so long-idle ones are still counted in the backlog. */
  private async syncOpenPullRequests(ctx: RunContext): Promise<void> {
    const url = apiUrl(['repos', ctx.repo.owner, ctx.repo.name, 'pulls'], {
      state: 'open',
      per_page: PAGE_SIZE,
    });
    for await (const body of ctx.client.paginate(url, ctx.signal)) {
      const page = parsePullRequests(body, ctx.repo.id);
      ctx.stats.rejectedRecords += page.rejected;
      this.options.github.upsertPullRequests(page.records);
      ctx.stats.pullRequests += page.records.length;
    }
  }

  private async syncIssues(ctx: RunContext): Promise<void> {
    await this.syncIssueList(ctx, { state: 'all', since: ctx.listFloor, per_page: PAGE_SIZE });
  }

  private async syncOpenIssues(ctx: RunContext): Promise<void> {
    await this.syncIssueList(ctx, { state: 'open', per_page: PAGE_SIZE });
  }

  private async syncIssueList(ctx: RunContext, query: Record<string, string | number>) {
    const url = apiUrl(['repos', ctx.repo.owner, ctx.repo.name, 'issues'], query);
    for await (const body of ctx.client.paginate(url, ctx.signal)) {
      const page = parseIssues(body, ctx.repo.id);
      ctx.stats.rejectedRecords += page.rejected;
      this.options.github.upsertIssues(page.records);
      ctx.stats.issues += page.records.length;
    }
  }

  /** Sizes of merged PRs and review sets, for the PRs that need refreshing. */
  private async syncPullRequestDetails(ctx: RunContext): Promise<void> {
    const recentCutoff = toIsoTimestamp(
      new Date(Date.parse(ctx.run.startedAt) - RECENTLY_CLOSED_MS),
    );
    const states = this.options.github.pullRequestSyncStates(ctx.repo.id);
    await forEachWithConcurrency(states, PER_PR_CONCURRENCY, async (state) => {
      if (state.mergedAt !== null && !state.hasSize) {
        await this.fetchSize(ctx, state.number);
      }
      if (needsReviews(state, recentCutoff)) {
        await this.fetchReviews(ctx, state);
      }
    });
  }

  /**
   * Conversation comments are fetched only for merged PRs with no qualifying review before the
   * merge, to tell "commented only" apart from "no human feedback at all" (PLAN.md §4).
   */
  private async syncPullRequestComments(ctx: RunContext): Promise<void> {
    const reviewed = this.options.github.prNumbersReviewedBeforeMerge(ctx.repo.id);
    const pending = this.options.github
      .pullRequestSyncStates(ctx.repo.id)
      .filter(
        (state) =>
          state.mergedAt !== null &&
          !reviewed.has(state.number) &&
          (state.commentsSyncedAt === null || state.updatedAt > state.commentsSyncedAt),
      );
    await forEachWithConcurrency(pending, PER_PR_CONCURRENCY, (state) =>
      this.fetchComments(ctx, state.number),
    );
  }

  private async fetchSize(ctx: RunContext, number: number): Promise<void> {
    const response = await this.getOrSkipMissing(
      ctx,
      apiUrl(['repos', ctx.repo.owner, ctx.repo.name, 'pulls', number]),
    );
    if (response === null) return;
    const size = PullRequestSizeSchema.safeParse(response);
    if (!size.success) {
      ctx.stats.rejectedRecords += 1;
      return;
    }
    this.options.github.setPullRequestSize(
      ctx.repo.id,
      number,
      size.data.additions,
      size.data.deletions,
    );
    ctx.stats.sizesFetched += 1;
  }

  private async fetchReviews(ctx: RunContext, state: PullRequestSyncState): Promise<void> {
    const url = apiUrl(['repos', ctx.repo.owner, ctx.repo.name, 'pulls', state.number, 'reviews'], {
      per_page: PAGE_SIZE,
    });
    const fetchedAt = toIsoTimestamp(this.now());
    let first;
    try {
      first = await ctx.client.get(url, { etag: state.reviewsEtag, signal: ctx.signal });
    } catch (error) {
      if (isNotFound(error)) {
        ctx.stats.missingUpstream += 1;
        return;
      }
      throw error;
    }
    if (first.notModified) {
      // `notModified` is only possible when we sent an ETag, which we only store for one-page sets.
      this.options.github.markReviewsUnchanged(
        ctx.repo.id,
        state.number,
        fetchedAt,
        state.reviewsEtag ?? '',
      );
      return;
    }
    const page = parseReviews(first.body);
    const reviews = [...page.records];
    ctx.stats.rejectedRecords += page.rejected;
    if (first.next !== null) {
      for await (const body of ctx.client.paginate(first.next, ctx.signal)) {
        const more = parseReviews(body);
        reviews.push(...more.records);
        ctx.stats.rejectedRecords += more.rejected;
      }
    }
    // A first-page ETag says nothing about later pages, so it is kept only for one-page sets.
    const etag = first.next === null ? first.etag : null;
    this.options.github.replaceReviews(ctx.repo.id, state.number, reviews, { at: fetchedAt, etag });
    ctx.stats.reviewSetsFetched += 1;
  }

  private async fetchComments(ctx: RunContext, number: number): Promise<void> {
    const url = apiUrl(['repos', ctx.repo.owner, ctx.repo.name, 'issues', number, 'comments'], {
      per_page: PAGE_SIZE,
    });
    const fetchedAt = toIsoTimestamp(this.now());
    const comments = [];
    try {
      for await (const body of ctx.client.paginate(url, ctx.signal)) {
        const page = parseComments(body);
        comments.push(...page.records);
        ctx.stats.rejectedRecords += page.rejected;
      }
    } catch (error) {
      if (isNotFound(error)) {
        ctx.stats.missingUpstream += 1;
        return;
      }
      throw error;
    }
    this.options.github.replaceComments(ctx.repo.id, number, comments, fetchedAt);
    ctx.stats.commentSetsFetched += 1;
  }

  /** GETs a single resource; a 404 (e.g. a deleted PR) is counted and skipped. */
  private async getOrSkipMissing(ctx: RunContext, url: URL): Promise<unknown> {
    try {
      const response = await ctx.client.get(url, { signal: ctx.signal });
      return response.notModified ? null : response.body;
    } catch (error) {
      if (isNotFound(error)) {
        ctx.stats.missingUpstream += 1;
        return null;
      }
      throw error;
    }
  }
}

/** Decides backfill vs incremental and how far back lists must be read. */
export function planSync(
  coverage: { historyStart: IsoTimestamp | null; completeThrough: IsoTimestamp | null } | undefined,
  requestedFloor: IsoTimestamp,
): { mode: SyncMode; historyFloor: IsoTimestamp; listFloor: IsoTimestamp } {
  const historyStart = coverage?.historyStart ?? null;
  const completeThrough = coverage?.completeThrough ?? null;
  if (historyStart === null || completeThrough === null || requestedFloor < historyStart) {
    return { mode: 'backfill', historyFloor: requestedFloor, listFloor: requestedFloor };
  }
  const cursor = toIsoTimestamp(new Date(Date.parse(completeThrough) - CURSOR_OVERLAP_MS));
  return { mode: 'incremental', historyFloor: historyStart, listFloor: cursor };
}

export function needsReviews(state: PullRequestSyncState, recentlyClosedCutoff: IsoTimestamp) {
  return (
    state.reviewsSyncedAt === null ||
    state.updatedAt > state.reviewsSyncedAt ||
    state.closedAt === null ||
    state.closedAt >= recentlyClosedCutoff
  );
}

function isNotFound(error: unknown): boolean {
  return error instanceof GitHubError && error.code === 'UPSTREAM_NOT_FOUND';
}

function emptyStats(): SyncStats {
  return {
    requests: 0,
    notModified: 0,
    pullRequests: 0,
    issues: 0,
    reviewSetsFetched: 0,
    commentSetsFetched: 0,
    sizesFetched: 0,
    rejectedRecords: 0,
    missingUpstream: 0,
    rateLimitRemaining: -1,
  };
}

function describeFailure(error: unknown): { code: string; message: string } {
  if (error instanceof GitHubError) {
    if (error.code === 'ABORTED') {
      return { code: 'INTERRUPTED', message: 'The server stopped before this sync finished' };
    }
    const retry = error.details.retryAt
      ? ` (retry after ${error.details.retryAt.toISOString()})`
      : '';
    return { code: error.code, message: `${error.message}${retry}` };
  }
  return { code: 'INTERNAL_ERROR', message: 'Unexpected error during sync' };
}
