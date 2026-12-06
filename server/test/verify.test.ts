import { describe, expect, it } from 'vitest';
import { dayStart, DAY_MS, periodOf } from '../src/metrics/window.js';
import { formatReport, ourCounts, reconcile, searchQueries } from '../src/verify/reconcile.js';
import { dataset } from './fixtures/metrics-fixture.js';

// Mocked: the reconciliation logic; `npm run verify` itself calls live GitHub.

const W = periodOf(dayStart('2026-11-08'), 7);
const LONG_AGO = { periodEnd: W.window.end, now: W.window.end + 30 * DAY_MS };

describe('npm run verify (logic)', () => {
  it('builds inclusive whole-day search ranges', () => {
    expect(searchQueries('fastify/fastify', W)).toEqual({
      prsOpened:
        'repo:fastify/fastify is:pr created:2026-11-08T00:00:00+00:00..2026-11-14T23:59:59+00:00',
      prsMerged:
        'repo:fastify/fastify is:pr is:merged merged:2026-11-08T00:00:00+00:00..2026-11-14T23:59:59+00:00',
      issuesOpened:
        'repo:fastify/fastify is:issue created:2026-11-08T00:00:00+00:00..2026-11-14T23:59:59+00:00',
      issuesClosed:
        'repo:fastify/fastify is:issue closed:2026-11-08T00:00:00+00:00..2026-11-14T23:59:59+00:00',
    });
  });

  it('counts with bots included (worksheet "includeBots=true")', () => {
    expect(ourCounts(dataset, W)).toEqual({
      prsOpened: 8,
      prsMerged: 6,
      issuesOpened: 3,
      issuesClosed: 3,
    });
  });

  it('classifies matches, explained differences and mismatches', () => {
    const complete = { totalCount: 10, incompleteResults: false };
    expect(reconcile('prsMerged', 10, complete, LONG_AGO).status).toBe('match');
    expect(reconcile('prsMerged', 9, complete, LONG_AGO)).toMatchObject({
      status: 'mismatch',
      difference: -1,
    });
    expect(
      reconcile('prsMerged', 9, { totalCount: 10, incompleteResults: true }, LONG_AGO).status,
    ).toBe('explained');
    const recent = { periodEnd: W.window.end, now: W.window.end + DAY_MS - 1 };
    const delayed = reconcile('prsMerged', 9, complete, recent);
    expect(delayed.status).toBe('explained');
    expect(delayed.note).toContain('indexing delay');
  });

  it('prints a table with the known differences', () => {
    const report = formatReport(
      ['header'],
      [reconcile('prsOpened', 7, { totalCount: 7, incompleteResults: false }, LONG_AGO)],
    );
    expect(report).toContain('prsOpened  7     7       0     match');
    expect(report).toContain('Known differences:');
  });
});
