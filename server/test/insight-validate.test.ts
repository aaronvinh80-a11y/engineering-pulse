import { describe, expect, it } from 'vitest';
import { CASES, caseInputs } from '../eval/cases.js';
import type { InsightOutput } from '../src/insights/schema.js';
import { directionOf, validateInsight, type ValidationCode } from '../src/insights/validate.js';
import { validOutput, valueOf } from './fixtures/insights.js';

// Mocked validator eval (PLAN.md §9): canned model answers, one per failure the validator must
// catch, against the fact sheet of the `review-bottleneck` synthetic case. No model is called.

const bottleneck = CASES.find((c) => c.id === 'review-bottleneck');
if (bottleneck === undefined) throw new Error('missing case');
const { sheet } = caseInputs(bottleneck.dataset);

type Mutation = (output: InsightOutput) => void;

function hypothesis(output: InsightOutput) {
  const h = output.hypotheses[0];
  if (h === undefined) throw new Error('fixture has no hypothesis');
  return h;
}
function observation(output: InsightOutput, i = 0) {
  const o = output.observations[i];
  if (o === undefined) throw new Error('fixture has no such observation');
  return o;
}

function codesAfter(mutate: Mutation): ValidationCode[] {
  const output = structuredClone(validOutput(sheet));
  mutate(output);
  const result = validateInsight(output, sheet);
  return result.ok ? [] : [...new Set(result.errors.map((e) => e.code))];
}

const cases: [string, Mutation, ValidationCode][] = [
  [
    'a hallucinated fact id in prose',
    (o) => {
      o.summary = 'Throughput was {{fact:pr.velocity.current}}.';
    },
    'UNKNOWN_FACT',
  ],
  [
    'a hallucinated fact id in an observation',
    (o) => {
      observation(o).factIds.push('reviews.happiness.current');
    },
    'UNKNOWN_FACT',
  ],
  [
    'a claimed value that differs from the sheet',
    (o) => {
      const first = hypothesis(o).supportingEvidence[0];
      if (first) first.claimedValue = 30;
    },
    'CLAIMED_VALUE_MISMATCH',
  ],
  [
    'a number written in prose',
    (o) => {
      observation(o).text = 'The median wait went up about 6x.';
    },
    'DIGITS_IN_PROSE',
  ],
  [
    'a non-ASCII digit in prose',
    (o) => {
      o.summary = 'Waits rose ٦ fold.';
    },
    'DIGITS_IN_PROSE',
  ],
  [
    'a PR not listed in the sheet',
    (o) => {
      observation(o, 1).text = 'See {{pr:9999}}.';
    },
    'UNKNOWN_PR',
  ],
  [
    'a malformed placeholder',
    (o) => {
      o.summary = 'Waits rose to {{fact:pr.timeToFirstReviewHours.p50.current}.';
    },
    'BAD_PLACEHOLDER',
  ],
  [
    'a hypothesis without an alternative explanation',
    (o) => {
      hypothesis(o).alternativeExplanations = ['  '];
    },
    'MISSING_ALTERNATIVE',
  ],
  [
    'a hypothesis without supporting evidence',
    (o) => {
      hypothesis(o).supportingEvidence = [];
    },
    'MISSING_SUPPORT',
  ],
  [
    'an observation without facts',
    (o) => {
      observation(o).factIds = [];
    },
    'MISSING_FACTS',
  ],
  [
    'the wrong direction for a rising metric',
    (o) => {
      observation(o).direction = 'decreased';
    },
    'DIRECTION_MISMATCH',
  ],
  [
    'a direction for a fact without a comparison',
    (o) => {
      o.observations.push({
        text: 'One PR was slow.',
        direction: 'increased',
        factIds: ['prs.330.waitingForFirstReviewHours'],
      });
    },
    'DIRECTION_MISMATCH',
  ],
  [
    'a confidence score above one',
    (o) => {
      hypothesis(o).confidenceScore = 1.4;
    },
    'SCORE_OUT_OF_RANGE',
  ],
  [
    'insufficient_data without a reason',
    (o) => {
      o.status = 'insufficient_data';
      o.insufficientDataReason = null;
    },
    'MISSING_REASON',
  ],
  [
    'an empty summary with status ok',
    (o) => {
      o.summary = ' ';
    },
    'EMPTY_SUMMARY',
  ],
];

describe('validator eval (mocked)', () => {
  it('accepts the correct answer', () => {
    expect(validateInsight(validOutput(sheet), sheet)).toMatchObject({ ok: true });
  });

  it.each(cases)('rejects %s', (_name, mutate, code) => {
    expect(codesAfter(mutate)).toContain(code);
  });

  it('accepts a claimed value given with more precision than the fact', () => {
    const value = valueOf(sheet, 'pr.timeToFirstReviewHours.p50.current');
    expect(
      codesAfter((o) => {
        const first = hypothesis(o).supportingEvidence[0];
        if (first) first.claimedValue = value + 0.04;
      }),
    ).toEqual([]);
  });

  it('rejects output that is not the schema, naming the path', () => {
    const result = validateInsight({ status: 'great', summary: 3 }, sheet);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.every((e) => e.code === 'SCHEMA')).toBe(true);
      expect(result.errors.map((e) => e.path)).toContain('status');
    }
  });

  it('reports every failure at once, not just the first', () => {
    const codes = codesAfter((o) => {
      o.summary = 'Up 6x.';
      hypothesis(o).alternativeExplanations = [];
    });
    expect(codes).toEqual(expect.arrayContaining(['DIGITS_IN_PROSE', 'MISSING_ALTERNATIVE']));
  });
});

describe('directionOf (mocked)', () => {
  const facts = new Map(
    [
      { id: 'a.current', value: 10 },
      { id: 'a.previous', value: 8 },
      { id: 'a.deltaPct', value: 25 },
      { id: 'b.current', value: 10.2 },
      { id: 'b.previous', value: 10 },
      { id: 'b.deltaPct', value: 2 },
      { id: 'c.current', value: 3 },
      { id: 'c.previous', value: 0 },
      { id: 'c.delta', value: 3 },
    ].map((f) => [f.id, { ...f, label: f.id, unit: 'count' as const }]),
  );

  it('uses deltaPct, with under five percent counting as flat', () => {
    expect(directionOf('a.current', facts)).toBe('increased');
    expect(directionOf('b.previous', facts)).toBe('flat');
  });

  it('uses the sign of the change when the previous value is zero', () => {
    expect(directionOf('c.current', facts)).toBe('increased');
  });

  it('has no direction for facts without a comparison', () => {
    expect(directionOf('quality.negativeDurations', facts)).toBeNull();
  });
});
