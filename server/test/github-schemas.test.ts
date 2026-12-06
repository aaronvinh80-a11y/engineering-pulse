import { describe, expect, it } from 'vitest';
import {
  parseComments,
  parseIssues,
  parsePullRequests,
  parseReviews,
} from '../src/github/schemas.js';

const pull = {
  id: 1,
  number: 7,
  user: { login: 'alice', type: 'User' },
  draft: false,
  created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-02T10:00:00Z',
  closed_at: null,
  merged_at: null,
  title: 'ignored free text',
  body: 'ignored free text',
};

describe('GitHub response parsing', () => {
  it('normalises timestamps and drops unused fields', () => {
    const { records, rejected } = parsePullRequests([pull], 100);
    expect(rejected).toBe(0);
    expect(records).toEqual([
      {
        id: 1,
        repoId: 100,
        number: 7,
        authorLogin: 'alice',
        authorIsBot: false,
        draft: false,
        createdAt: '2026-11-01T10:00:00.000Z',
        updatedAt: '2026-11-02T10:00:00.000Z',
        closedAt: null,
        mergedAt: null,
      },
    ]);
  });

  it('accepts offsets and converts them to UTC', () => {
    const { records } = parsePullRequests(
      [{ ...pull, created_at: '2026-11-01T12:00:00+02:00' }],
      1,
    );
    expect(records[0]?.createdAt).toBe('2026-11-01T10:00:00.000Z');
  });

  it('maps deleted users to ghost and detects bots', () => {
    const { records } = parsePullRequests(
      [
        { ...pull, id: 1, user: null },
        { ...pull, id: 2, user: { login: 'dependabot[bot]', type: 'Bot' } },
        { ...pull, id: 3, user: { login: 'renovate[bot]', type: 'User' } },
      ],
      1,
    );
    expect(records.map((r) => [r.authorLogin, r.authorIsBot])).toEqual([
      ['ghost', false],
      ['dependabot[bot]', true],
      ['renovate[bot]', true],
    ]);
  });

  it('rejects and counts records with missing or invalid timestamps', () => {
    const { records, rejected } = parsePullRequests(
      [pull, { ...pull, id: 2, created_at: null }, { ...pull, id: 3, updated_at: 'yesterday' }],
      1,
    );
    expect(records).toHaveLength(1);
    expect(rejected).toBe(2);
  });

  it('skips pending reviews but rejects unknown states and missing submitted_at', () => {
    const review = {
      id: 1,
      user: { login: 'bob', type: 'User' },
      state: 'APPROVED',
      submitted_at: '2026-11-01T00:00:00Z',
    };
    const { records, rejected } = parseReviews([
      review,
      { ...review, id: 2, state: 'PENDING', submitted_at: null },
      { ...review, id: 3, state: 'SOMETHING_NEW' },
      { ...review, id: 4, submitted_at: null },
    ]);
    expect(records.map((r) => r.id)).toEqual([1]);
    expect(rejected).toBe(2);
  });

  it('drops pull requests from the issues list', () => {
    const issue = {
      id: 9,
      number: 3,
      user: { login: 'dave', type: 'User' },
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
      closed_at: null,
    };
    const { records } = parseIssues([issue, { ...issue, id: 10, pull_request: {} }], 1);
    expect(records.map((r) => r.id)).toEqual([9]);
  });

  it('keeps comment metadata only', () => {
    const { records } = parseComments([
      {
        id: 5,
        user: { login: 'carol', type: 'User' },
        created_at: '2026-11-01T00:00:00Z',
        body: 'secret text',
      },
    ]);
    expect(records).toEqual([
      { id: 5, authorLogin: 'carol', authorIsBot: false, createdAt: '2026-11-01T00:00:00.000Z' },
    ]);
  });

  it('rejects a body that is not a list', () => {
    expect(() => parsePullRequests({ message: 'Not Found' }, 1)).toThrow(/unexpected list shape/);
  });
});
