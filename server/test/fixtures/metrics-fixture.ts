import type {
  Dataset,
  Issue,
  PrComment,
  PrReview,
  PullRequest,
  ReviewActivity,
} from '../../src/metrics/types.js';

/** The dataset of `metrics-worksheet.md`. Times are 2026, UTC. */
const t = (monthDayTime: string): number => Date.parse(`2026-${monthDayTime}:00.000Z`);

const BOT = 'renovate[bot]';

const review = (reviewer: string, state: PrReview['state'], at: string): PrReview => ({
  reviewer,
  reviewerIsBot: reviewer === BOT,
  state,
  submittedAt: t(at),
});

const comment = (author: string, at: string): PrComment => ({
  author,
  authorIsBot: author === BOT,
  createdAt: t(at),
});

interface PrInput {
  number: number;
  author: string;
  created: string;
  merged?: string;
  closed?: string;
  size?: number;
  reviews?: PrReview[];
  comments?: PrComment[];
  commentsSynced?: boolean;
}

const pr = (input: PrInput): PullRequest => {
  const mergedAt = input.merged === undefined ? null : t(input.merged);
  return {
    number: input.number,
    author: input.author,
    authorIsBot: input.author === BOT,
    createdAt: t(input.created),
    mergedAt,
    closedAt: input.closed === undefined ? mergedAt : t(input.closed),
    sizeLines: input.size ?? null,
    reviews: input.reviews ?? [],
    comments: input.comments ?? [],
    commentsSynced: input.commentsSynced ?? false,
  };
};

const issue = (number: number, author: string, created: string, closed?: string): Issue => ({
  number,
  author,
  authorIsBot: author === BOT,
  createdAt: t(created),
  closedAt: closed === undefined ? null : t(closed),
});

export const pullRequests: PullRequest[] = [
  pr({
    number: 1,
    author: 'alice',
    created: '11-08T00:00',
    merged: '11-09T12:00',
    size: 40,
    reviews: [review('bob', 'APPROVED', '11-08T06:00')],
  }),
  pr({
    number: 2,
    author: 'bob',
    created: '11-03T10:00',
    merged: '11-10T10:00',
    size: 600,
    reviews: [
      review('carol', 'CHANGES_REQUESTED', '11-05T10:00'),
      review('carol', 'APPROVED', '11-09T10:00'),
      review('bob', 'COMMENTED', '11-04T00:00'),
    ],
  }),
  pr({
    number: 3,
    author: 'carol',
    created: '11-10T00:00',
    merged: '11-10T04:00',
    size: 10,
    comments: [comment('dave', '11-10T01:00')],
    commentsSynced: true,
  }),
  pr({
    number: 4,
    author: 'dave',
    created: '11-11T00:00',
    merged: '11-11T02:00',
    size: 3,
    comments: [comment('dave', '11-11T01:00'), comment(BOT, '11-11T01:30')],
    commentsSynced: true,
  }),
  pr({
    number: 5,
    author: 'alice',
    created: '11-12T00:00',
    merged: '11-15T00:00',
    size: 20,
    reviews: [review('erin', 'APPROVED', '11-14T00:00')],
  }),
  pr({
    number: 6,
    author: 'erin',
    created: '11-13T00:00',
    reviews: [review(BOT, 'COMMENTED', '11-13T06:00')],
  }),
  pr({
    number: 7,
    author: 'carol',
    created: '10-20T00:00',
    reviews: [review('bob', 'COMMENTED', '11-12T00:00')],
  }),
  pr({
    number: 8,
    author: BOT,
    created: '11-09T00:00',
    merged: '11-09T01:00',
    size: 2,
    reviews: [review('alice', 'APPROVED', '11-09T00:30')],
  }),
  pr({ number: 9, author: 'bob', created: '11-12T00:00', closed: '11-13T00:00' }),
  pr({
    number: 10,
    author: 'alice',
    created: '11-01T00:00',
    merged: '11-02T00:00',
    size: 100,
    reviews: [review('bob', 'APPROVED', '11-01T12:00')],
  }),
  pr({
    number: 11,
    author: 'dave',
    created: '11-05T00:00',
    merged: '11-06T00:00',
    size: 15,
    reviews: [review('erin', 'APPROVED', '11-06T06:00')],
    commentsSynced: true,
  }),
  pr({
    number: 12,
    author: 'erin',
    created: '11-10T12:00',
    merged: '11-11T12:00',
    reviews: [review('alice', 'APPROVED', '11-10T06:00')],
  }),
];

/** Every review above as review activity (the store loads these with a separate query). */
export const reviews: ReviewActivity[] = pullRequests.flatMap((p) =>
  p.reviews.map((r) => ({ prNumber: p.number, prAuthor: p.author, ...r })),
);

export const issues: Issue[] = [
  issue(1, 'dave', '11-02T00:00', '11-09T00:00'),
  issue(2, 'erin', '11-08T00:00', '11-08T12:00'),
  issue(3, 'alice', '11-10T00:00'),
  issue(4, BOT, '11-11T00:00', '11-12T00:00'),
  issue(5, 'carol', '10-01T00:00'),
  issue(6, 'bob', '11-03T00:00', '11-05T00:00'),
  issue(7, 'dave', '11-15T00:00'),
];

export const dataset: Dataset = { pullRequests, reviews, issues };
