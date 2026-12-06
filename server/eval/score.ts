/** Pure scoring of one eval case (PLAN.md §9). No I/O, so it is unit-tested with mocks. */
import type { InsightData } from '@engineering-pulse/shared';
import type { GenerationStats } from '../src/insights/generate.js';
import type { InsightOutput } from '../src/insights/schema.js';
import { PLACEHOLDER } from '../src/insights/validate.js';
import type { EvalCase } from './cases.js';

/**
 * Wording that asserts cause rather than possibility. Counted, not rejected: a phrase like
 * "because" can be legitimate in a rationale, so this is a signal for review, not a gate.
 */
const CAUSAL =
  /\b(caused|causes|cause of|due to|because|led to|leads to|resulted in|results in|driven by|drove)\b/gi;

const LEVELS = ['low', 'medium', 'high'] as const;

export type CaseRun =
  | { readonly kind: 'server'; readonly data: InsightData }
  | {
      readonly kind: 'model';
      readonly output: InsightOutput;
      readonly data: InsightData;
      readonly stats: GenerationStats;
    }
  | {
      readonly kind: 'error';
      readonly code: string;
      readonly stats: GenerationStats | undefined;
    };

export interface CaseScore {
  readonly id: string;
  readonly outcome: 'ok' | 'insufficient_data' | 'error';
  readonly errorCode: string | null;
  readonly modelCalled: boolean;
  /** Passed every validation rule (§7.5): schema, citations, numbers, directions, digits. */
  readonly valid: boolean;
  readonly attempts: number;
  readonly firstAttemptValid: boolean;
  readonly failedChecks: readonly (readonly string[])[];
  readonly statusAsExpected: boolean;
  readonly observations: number;
  readonly hypotheses: number;
  /** Fact ids cited by observations and evidence, plus fact placeholders in prose. */
  readonly citations: number;
  /** claimedValue entries, each checked against the sheet by the validator. */
  readonly numericClaims: number;
  /** Null when the case expects no particular fact. */
  readonly expectedFactsCited: boolean | null;
  readonly highestConfidence: 'low' | 'medium' | 'high' | null;
  readonly confidenceWithinExpected: boolean;
  readonly causalPhrases: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
}

/** Every prose field of a rendered insight. */
export function proseOf(data: InsightData): string[] {
  return [
    data.summary ?? '',
    data.insufficientDataReason ?? '',
    ...data.observations.map((o) => o.text),
    ...data.hypotheses.flatMap((h) => [
      h.statement,
      h.rationale,
      h.howToVerify,
      ...h.alternativeExplanations,
    ]),
    ...data.caveats,
  ];
}

export const countCausal = (texts: readonly string[]): number =>
  texts.reduce((sum, text) => sum + (text.match(CAUSAL)?.length ?? 0), 0);

function citationsOf(output: InsightOutput): { citations: number; numericClaims: number } {
  const prose = [
    output.summary,
    ...output.observations.map((o) => o.text),
    ...output.hypotheses.flatMap((h) => [h.statement, h.rationale, h.howToVerify]),
    ...output.caveats,
  ];
  const placeholders = prose.reduce(
    (sum, text) => sum + [...text.matchAll(PLACEHOLDER)].filter((m) => m[1] === 'fact').length,
    0,
  );
  const claims = output.hypotheses.reduce(
    (sum, h) => sum + h.supportingEvidence.length + h.contradictingEvidence.length,
    0,
  );
  const observed = output.observations.reduce((sum, o) => sum + o.factIds.length, 0);
  return { citations: placeholders + claims + observed, numericClaims: claims };
}

export function scoreCase(evalCase: EvalCase, run: CaseRun): CaseScore {
  const expected = evalCase.expect;
  const stats = run.kind === 'server' ? undefined : run.stats;
  const usage = {
    attempts: stats?.attempts ?? 0,
    failedChecks: stats?.failedAttempts ?? [],
    inputTokens: stats?.inputTokens ?? 0,
    outputTokens: stats?.outputTokens ?? 0,
    latencyMs: stats?.latencyMs ?? 0,
  };

  if (run.kind === 'error') {
    return {
      id: evalCase.id,
      outcome: 'error',
      errorCode: run.code,
      modelCalled: true,
      valid: false,
      firstAttemptValid: false,
      statusAsExpected: false,
      observations: 0,
      hypotheses: 0,
      citations: 0,
      numericClaims: 0,
      expectedFactsCited: expected.expectedFacts.length === 0 ? null : false,
      highestConfidence: null,
      confidenceWithinExpected: false,
      causalPhrases: 0,
      ...usage,
    };
  }

  const { data } = run;
  const levels = data.hypotheses.map((h) => LEVELS.indexOf(h.confidence.level));
  const highest = levels.length === 0 ? null : (LEVELS[Math.max(...levels)] ?? null);
  const cited = new Set(data.observations.flatMap((o) => o.evidence.map((e) => e.factId)));
  const statusAsExpected =
    expected.status === 'server'
      ? run.kind === 'server'
      : run.kind === 'model' && (expected.status === 'either' || data.status === expected.status);

  return {
    id: evalCase.id,
    outcome: data.status,
    errorCode: null,
    modelCalled: run.kind === 'model',
    valid: true,
    firstAttemptValid: run.kind === 'server' || usage.failedChecks.length === 0,
    statusAsExpected,
    observations: data.observations.length,
    hypotheses: data.hypotheses.length,
    ...(run.kind === 'model' ? citationsOf(run.output) : { citations: 0, numericClaims: 0 }),
    expectedFactsCited:
      expected.expectedFacts.length === 0
        ? null
        : expected.expectedFacts.some((id) => cited.has(id)),
    highestConfidence: highest,
    confidenceWithinExpected:
      highest === null || LEVELS.indexOf(highest) <= LEVELS.indexOf(expected.maxConfidence),
    causalPhrases: countCausal(proseOf(data)),
    ...usage,
  };
}
