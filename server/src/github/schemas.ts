import { z } from 'zod';
import type {
  CommentRecord,
  IssueRecord,
  PullRequestRecord,
  RepositoryRecord,
  ReviewRecord,
  ReviewState,
} from '../db/github-store.js';
import { toIsoTimestamp } from '../time.js';
import { GitHubError } from './errors.js';

// Only the fields this service uses are declared; everything else GitHub sends is dropped,
// including all free text (titles, bodies, comment text).

const timestamp = z.iso.datetime({ offset: true }).transform((value) => toIsoTimestamp(value));

/** GitHub returns `null` for deleted accounts; they are shown as "ghost", like on github.com. */
const user = z
  .object({ login: z.string().min(1).max(100), type: z.string() })
  .nullable()
  .transform((value) => value ?? { login: 'ghost', type: 'User' });

const isBot = (account: { login: string; type: string }): boolean =>
  account.type === 'Bot' || account.login.endsWith('[bot]');

export const RepositorySchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  full_name: z.string(),
  default_branch: z.string(),
  private: z.boolean(),
  owner: z.object({ login: z.string() }),
});

export function toRepositoryRecord(raw: z.infer<typeof RepositorySchema>): RepositoryRecord {
  return {
    id: raw.id,
    owner: raw.owner.login,
    name: raw.name,
    fullName: raw.full_name,
    defaultBranch: raw.default_branch,
  };
}

const PullRequestSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  user,
  draft: z.boolean().optional(),
  created_at: timestamp,
  updated_at: timestamp,
  closed_at: timestamp.nullable(),
  merged_at: timestamp.nullable(),
});

export const PullRequestSizeSchema = z.object({
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

const REVIEW_STATES = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'] as const;

const ReviewSchema = z.object({
  id: z.number().int().positive(),
  user,
  state: z.enum(REVIEW_STATES),
  submitted_at: timestamp,
});

const CommentSchema = z.object({
  id: z.number().int().positive(),
  user,
  created_at: timestamp,
});

const IssueSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  user,
  created_at: timestamp,
  updated_at: timestamp,
  closed_at: timestamp.nullable(),
});

export interface ParsedPage<T> {
  readonly records: T[];
  /** Items that failed validation (e.g. missing timestamps); counted, never stored. */
  readonly rejected: number;
}

function parsePage<S extends z.ZodType, T>(
  body: unknown,
  schema: S,
  map: (item: z.output<S>) => T | null,
): ParsedPage<T> {
  if (!Array.isArray(body)) {
    throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'GitHub returned an unexpected list shape');
  }
  const records: T[] = [];
  let rejected = 0;
  for (const item of body) {
    const result = schema.safeParse(item);
    if (!result.success) {
      rejected += 1;
      continue;
    }
    const record = map(result.data);
    if (record !== null) records.push(record);
  }
  return { records, rejected };
}

export function parsePullRequests(body: unknown, repoId: number): ParsedPage<PullRequestRecord> {
  return parsePage(body, PullRequestSchema, (pr) => ({
    id: pr.id,
    repoId,
    number: pr.number,
    authorLogin: pr.user.login,
    authorIsBot: isBot(pr.user),
    draft: pr.draft ?? false,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    closedAt: pr.closed_at,
    mergedAt: pr.merged_at,
  }));
}

/**
 * Pending reviews are drafts visible only to their author; they are skipped, not rejected.
 * Any other review with an unknown state or no `submitted_at` is rejected and counted.
 */
export function parseReviews(body: unknown): ParsedPage<ReviewRecord> {
  if (!Array.isArray(body)) {
    throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'GitHub returned an unexpected list shape');
  }
  const submitted = body.filter(
    (item: unknown) =>
      !(typeof item === 'object' && item !== null && 'state' in item && item.state === 'PENDING'),
  );
  return parsePage(submitted, ReviewSchema, (review) => ({
    id: review.id,
    reviewerLogin: review.user.login,
    reviewerIsBot: isBot(review.user),
    state: review.state satisfies ReviewState,
    submittedAt: review.submitted_at,
  }));
}

export function parseComments(body: unknown): ParsedPage<CommentRecord> {
  return parsePage(body, CommentSchema, (comment) => ({
    id: comment.id,
    authorLogin: comment.user.login,
    authorIsBot: isBot(comment.user),
    createdAt: comment.created_at,
  }));
}

/**
 * Parses an issues page. The issues API also lists pull requests (marked by a `pull_request`
 * key); those are dropped before validation, since they are synced from the pulls API.
 */
export function parseIssues(body: unknown, repoId: number): ParsedPage<IssueRecord> {
  if (!Array.isArray(body)) {
    throw new GitHubError('UPSTREAM_BAD_RESPONSE', 'GitHub returned an unexpected list shape');
  }
  const issuesOnly = body.filter(
    (item: unknown) => !(typeof item === 'object' && item !== null && 'pull_request' in item),
  );
  return parsePage(issuesOnly, IssueSchema, (issue) => ({
    id: issue.id,
    repoId,
    number: issue.number,
    authorLogin: issue.user.login,
    authorIsBot: isBot(issue.user),
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    closedAt: issue.closed_at,
  }));
}
