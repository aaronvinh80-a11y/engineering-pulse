import { describe, expect, it } from 'vitest';
import { CASES, caseInputs } from '../eval/cases.js';
import { countCausal, scoreCase } from '../eval/score.js';
import { insufficientInsight, renderInsight } from '../src/insights/generate.js';
import { validOutput } from './fixtures/insights.js';

// Mocked: scoring of eval runs, on canned results. The live eval itself is `npm run eval:llm`.

const caseNamed = (id: string) => {
  const found = CASES.find((c) => c.id === id);
  if (found === undefined) throw new Error(`missing case ${id}`);
  return found;
};
const stats = {
  model: 'claude-sonnet-5-5',
  attempts: 2,
  inputTokens: 3000,
  outputTokens: 900,
  cacheReadInputTokens: 0,
  latencyMs: 4200,
  failedAttempts: [['DIGITS_IN_PROSE' as const]],
};

describe('eval scoring (mocked)', () => {
  it('scores a valid model answer', () => {
    const evalCase = caseNamed('review-bottleneck');
    const { sheet } = caseInputs(evalCase.dataset);
    const output = validOutput(sheet);
    const data = renderInsight(
      output,
      sheet,
      { model: 'm', effort: 'medium' },
      '2026-12-06T00:00:00.000Z',
    );
    expect(scoreCase(evalCase, { kind: 'model', output, data, stats })).toMatchObject({
      outcome: 'ok',
      valid: true,
      attempts: 2,
      firstAttemptValid: false,
      statusAsExpected: true,
      observations: 2,
      hypotheses: 1,
      // 4 fact placeholders (2 summary, 1 per observation) + 2 claimed values + 3 observation ids
      citations: 9,
      numericClaims: 2,
      expectedFactsCited: true,
      highestConfidence: 'high',
      confidenceWithinExpected: true,
      causalPhrases: 0,
      inputTokens: 3000,
    });
  });

  it('flags confidence above what the case allows', () => {
    const evalCase = { ...caseNamed('no-change'), dataset: caseNamed('review-bottleneck').dataset };
    const { sheet } = caseInputs(evalCase.dataset);
    const output = validOutput(sheet);
    const data = renderInsight(
      output,
      sheet,
      { model: 'm', effort: 'medium' },
      '2026-12-06T00:00:00.000Z',
    );
    expect(
      scoreCase(evalCase, { kind: 'model', output, data, stats }).confidenceWithinExpected,
    ).toBe(false);
  });

  it('expects the server, not the model, to answer a too-quiet case', () => {
    const evalCase = caseNamed('too-quiet');
    const { sheet } = caseInputs(evalCase.dataset);
    const data = insufficientInsight('quiet', sheet, '2026-12-06T00:00:00.000Z');
    expect(scoreCase(evalCase, { kind: 'server', data })).toMatchObject({
      outcome: 'insufficient_data',
      modelCalled: false,
      statusAsExpected: true,
      attempts: 0,
    });
  });

  it('records a provider error', () => {
    expect(
      scoreCase(caseNamed('no-change'), { kind: 'error', code: 'LLM_TIMEOUT', stats: undefined }),
    ).toMatchObject({ outcome: 'error', errorCode: 'LLM_TIMEOUT', valid: false });
  });

  it('counts causal wording, case-insensitively', () => {
    expect(
      countCausal(['Waits rose because reviewers left.', 'Due to holidays; this caused delays.']),
    ).toBe(3);
    expect(countCausal(['This may reflect fewer reviewers.'])).toBe(0);
  });
});
