// Mocked: pure functions, no network.
import { describe, expect, it } from 'vitest';
import { prOfFact, pullRequestUrl, splitPrReferences } from './pr-links';

describe('splitPrReferences', () => {
  it('splits text around PR references', () => {
    expect(splitPrReferences('Slowest were #12 and #3456.')).toEqual([
      { kind: 'text', text: 'Slowest were ' },
      { kind: 'pr', number: 12 },
      { kind: 'text', text: ' and ' },
      { kind: 'pr', number: 3456 },
      { kind: 'text', text: '.' },
    ]);
  });

  it('keeps markup as plain text', () => {
    expect(splitPrReferences('<img src=x onerror=alert(1)>')).toEqual([
      { kind: 'text', text: '<img src=x onerror=alert(1)>' },
    ]);
  });

  it('returns nothing for empty text', () => {
    expect(splitPrReferences('')).toEqual([]);
  });
});

describe('prOfFact', () => {
  it('reads the PR number from per-PR fact ids only', () => {
    expect(prOfFact('prs.6123.cycleTimeHours')).toBe(6123);
    expect(prOfFact('current.cycleTime.median')).toBeNull();
  });
});

describe('pullRequestUrl', () => {
  it('builds an encoded GitHub link', () => {
    expect(pullRequestUrl('fastify/fastify', 42)).toBe(
      'https://github.com/fastify/fastify/pull/42',
    );
    expect(pullRequestUrl('a b/c', 1)).toBe('https://github.com/a%20b/c/pull/1');
  });
});
