import type { CountComparison, RateComparison } from '@engineering-pulse/shared';
import { type Distribution, type QuantileKey, type Rate, round, roundOrNull } from './stats.js';

/** Either side with fewer values than this is flagged `lowSample` (PLAN.md §3). */
export const LOW_SAMPLE_N = 5;

const HOURS_DIGITS = 1;
const RATE_DIGITS = 3;
const PCT_DIGITS = 1;

/** `delta / previous × 100` when `previous > 0`, else null (PLAN.md §4). */
function deltaPct(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous <= 0) return null;
  return round(((current - previous) / previous) * 100, PCT_DIGITS);
}

const delta = (current: number | null, previous: number | null, digits: number) =>
  current === null || previous === null ? null : round(current - previous, digits);

export function compareCounts(current: number, previous: number): CountComparison {
  return { current, previous, delta: current - previous, deltaPct: deltaPct(current, previous) };
}

type Stats<K extends QuantileKey> = Record<K, number | null>;

export interface DistributionComparison<K extends QuantileKey> {
  current: Stats<K> & { n: number };
  previous: Stats<K> & { n: number };
  delta: Stats<K>;
  deltaPct: Stats<K>;
  lowSample: boolean;
}

/**
 * Compares two distributions. Values are rounded for the response (hours and lines to one
 * decimal); deltas are computed from the unrounded values.
 */
export function compareDistributions<K extends QuantileKey>(
  keys: readonly K[],
  current: Distribution<K>,
  previous: Distribution<K>,
  digits = HOURS_DIGITS,
): DistributionComparison<K> {
  const pick = (f: (key: K) => number | null): Stats<K> =>
    // Object.fromEntries cannot express the key type; every key in `keys` is set.
    Object.fromEntries(keys.map((key) => [key, f(key)])) as Stats<K>;
  return {
    current: { ...pick((key) => roundOrNull(current[key], digits)), n: current.n },
    previous: { ...pick((key) => roundOrNull(previous[key], digits)), n: previous.n },
    delta: pick((key) => delta(current[key], previous[key], digits)),
    deltaPct: pick((key) => deltaPct(current[key], previous[key])),
    lowSample: current.n < LOW_SAMPLE_N || previous.n < LOW_SAMPLE_N,
  };
}

/** Compares two rates or shares (fractions 0–1, rounded to three decimals). */
export function compareRates(current: Rate, previous: Rate): RateComparison {
  return {
    current: { value: roundOrNull(current.value, RATE_DIGITS), n: current.n },
    previous: { value: roundOrNull(previous.value, RATE_DIGITS), n: previous.n },
    delta: delta(current.value, previous.value, RATE_DIGITS),
    deltaPct: deltaPct(current.value, previous.value),
    lowSample: current.n < LOW_SAMPLE_N || previous.n < LOW_SAMPLE_N,
  };
}
