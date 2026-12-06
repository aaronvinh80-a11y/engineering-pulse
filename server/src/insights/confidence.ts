import { round } from '../metrics/stats.js';
import type { Fact, FactSheet } from './facts.js';

export type ConfidenceLevel = 'low' | 'medium' | 'high';
export type CapReason =
  'LOW_SAMPLE' | 'SINGLE_SUPPORTING_FACT' | 'CONTRADICTING_EVIDENCE' | 'INCOMPLETE_COVERAGE';

/** Upper bounds of the score bands: low ≤ 0.4 < medium ≤ 0.7 < high. */
const LOW_MAX = 0.4;
const MEDIUM_MAX = 0.7;

export const levelOf = (score: number): ConfidenceLevel =>
  score <= LOW_MAX ? 'low' : score <= MEDIUM_MAX ? 'medium' : 'high';

export interface Confidence {
  readonly level: ConfidenceLevel;
  readonly score: number;
  /** True when a cap lowered the model's score. */
  readonly capped: boolean;
  /** Every cap whose condition held, whether or not it lowered the score. */
  readonly capReasons: CapReason[];
}

/**
 * Applies the deterministic caps of PLAN.md §7.7 to the model's proposed evidence-strength
 * score. Caps only ever lower the score. The result is a heuristic, not a probability.
 */
export function applyCaps(
  proposedScore: number,
  evidence: { readonly supporting: readonly string[]; readonly contradicting: readonly string[] },
  sheet: FactSheet,
): Confidence {
  const facts = new Map<string, Fact>(sheet.facts.map((fact) => [fact.id, fact]));
  const reasons: CapReason[] = [];
  let score = proposedScore;

  if (evidence.supporting.some((id) => facts.get(id)?.lowSample === true)) {
    reasons.push('LOW_SAMPLE');
    score = Math.min(score, LOW_MAX);
  }
  if (new Set(evidence.supporting).size === 1) {
    reasons.push('SINGLE_SUPPORTING_FACT');
    score = Math.min(score, MEDIUM_MAX);
  }
  if (evidence.contradicting.length > 0) {
    reasons.push('CONTRADICTING_EVIDENCE');
    // One level down: to the top of the band below (a low score stays where it is).
    const level = levelOf(score);
    if (level === 'high') score = MEDIUM_MAX;
    else if (level === 'medium') score = LOW_MAX;
  }
  if (!sheet.context.coverageComplete || sheet.context.periodPartial) {
    reasons.push('INCOMPLETE_COVERAGE');
    score = Math.min(score, MEDIUM_MAX);
  }

  const final = round(score, 2);
  return {
    level: levelOf(final),
    score: final,
    capped: final < round(proposedScore, 2),
    capReasons: reasons,
  };
}
