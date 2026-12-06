import { describe, expect, it } from 'vitest';
import { CASES, caseInputs } from '../eval/cases.js';
import { applyCaps, levelOf } from '../src/insights/confidence.js';
import type { Fact, FactSheet } from '../src/insights/facts.js';
import { formatFact, renderText } from '../src/insights/render.js';
import { canonicalJson } from '../src/insights/service.js';

// Mocked: confidence caps, rendering and the fact sheet, on synthetic data.

const fact = (id: string, value: number, extra: Partial<Fact> = {}): Fact => ({
  id,
  label: id,
  value,
  unit: 'count',
  ...extra,
});

function sheetWith(facts: Fact[], context: Partial<FactSheet['context']> = {}): FactSheet {
  return {
    factsVersion: '1',
    context: {
      period: { from: '2026-11-15', to: '2026-11-28', days: 14 },
      previousPeriod: { from: '2026-11-01', to: '2026-11-14' },
      coverageComplete: true,
      periodPartial: false,
      includeBots: false,
      ...context,
    },
    facts,
    pullRequests: [42],
  };
}

describe('confidence caps (mocked)', () => {
  const strong = sheetWith([fact('a', 1, { n: 30 }), fact('b', 2, { n: 30 })]);
  const both = { supporting: ['a', 'b'], contradicting: [] };

  it('maps scores to levels at the band edges', () => {
    expect([0.4, 0.41, 0.7, 0.71].map(levelOf)).toEqual(['low', 'medium', 'medium', 'high']);
  });

  it('keeps a well-supported score unchanged', () => {
    expect(applyCaps(0.85, both, strong)).toEqual({
      level: 'high',
      score: 0.85,
      capped: false,
      capReasons: [],
    });
  });

  it('caps a low-sample supporting fact at low', () => {
    const sheet = sheetWith([fact('a', 1, { lowSample: true }), fact('b', 2)]);
    expect(applyCaps(0.9, both, sheet)).toMatchObject({
      level: 'low',
      score: 0.4,
      capped: true,
      capReasons: ['LOW_SAMPLE'],
    });
  });

  it('caps a single supporting fact at medium', () => {
    expect(applyCaps(0.9, { supporting: ['a', 'a'], contradicting: [] }, strong)).toMatchObject({
      level: 'medium',
      score: 0.7,
      capReasons: ['SINGLE_SUPPORTING_FACT'],
    });
  });

  it('drops one level for contradicting evidence', () => {
    const contradicted = { supporting: ['a', 'b'], contradicting: ['b'] };
    expect(applyCaps(0.9, contradicted, strong)).toMatchObject({ level: 'medium', score: 0.7 });
    expect(applyCaps(0.6, contradicted, strong)).toMatchObject({ level: 'low', score: 0.4 });
    expect(applyCaps(0.3, contradicted, strong)).toMatchObject({
      level: 'low',
      score: 0.3,
      capped: false,
      capReasons: ['CONTRADICTING_EVIDENCE'],
    });
  });

  it('caps at medium when coverage is incomplete or the period partial', () => {
    for (const context of [{ coverageComplete: false }, { periodPartial: true }]) {
      const sheet = sheetWith(strong.facts.slice(), context);
      expect(applyCaps(0.95, both, sheet)).toMatchObject({
        level: 'medium',
        score: 0.7,
        capReasons: ['INCOMPLETE_COVERAGE'],
      });
    }
  });

  it('never raises a score', () => {
    expect(applyCaps(0.2, both, sheetWith([], { coverageComplete: false })).score).toBe(0.2);
  });
});

describe('rendering (mocked)', () => {
  const sheet = sheetWith([
    fact('h.current', 28.8, { unit: 'hours' }),
    fact('h.deltaPct', 620, { unit: 'percent' }),
    fact('h.delta', -2.5, { unit: 'hours' }),
    fact('s.delta', 12.5, { unit: 'percentagePoints' }),
    fact('size', 1200, { unit: 'lines' }),
  ]);

  it('formats each unit at its precision, with a sign on changes', () => {
    expect(sheet.facts.map(formatFact)).toEqual([
      '28.8 h',
      '+620.0%',
      '-2.5 h',
      '+12.5 pp',
      '1200.0 lines',
    ]);
  });

  it('replaces fact and PR placeholders with authoritative values', () => {
    expect(renderText('Up {{fact:h.deltaPct}} to {{fact:h.current}}; see {{pr:42}}.', sheet)).toBe(
      'Up +620.0% to 28.8 h; see #42.',
    );
  });
});

describe('fact sheet (mocked)', () => {
  const bottleneck = CASES.find((c) => c.id === 'review-bottleneck');
  if (bottleneck === undefined) throw new Error('missing case');
  const { sheet } = caseInputs(bottleneck.dataset);

  it('carries no logins, only numbers, ids and PR numbers', () => {
    const json = JSON.stringify(sheet);
    for (const login of ['ana', 'ben', 'rae', 'sam', 'tia', 'uma']) {
      expect(json).not.toMatch(new RegExp(`\\b${login}\\b`));
    }
  });

  it('has unique fact ids and only finite values', () => {
    const ids = sheet.facts.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(sheet.facts.every((f) => Number.isFinite(f.value))).toBe(true);
  });

  it('lists notable PRs, each with its numeric facts', () => {
    expect(sheet.pullRequests.length).toBeGreaterThan(0);
    for (const number of sheet.pullRequests) {
      expect(sheet.facts.some((f) => f.id.startsWith(`prs.${number}.`))).toBe(true);
    }
  });

  it('leaves out facts whose value is null instead of inventing one', () => {
    // `too-quiet` has no merged PR without human feedback, so that group's median is null.
    const quiet = CASES.find((c) => c.id === 'too-quiet');
    if (quiet === undefined) throw new Error('missing case');
    const ids = caseInputs(quiet.dataset).sheet.facts.map((f) => f.id);
    expect(ids).toContain('pr.feedback.noHumanFeedback.count.current');
    expect(ids.some((id) => id.startsWith('pr.cycleTimeByFeedback.noHumanFeedback'))).toBe(false);
  });
});

describe('canonicalJson (mocked)', () => {
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(
      canonicalJson({ a: { c: null, d: [2, { x: 2, y: 1 }] }, b: 1 }),
    );
  });
});
