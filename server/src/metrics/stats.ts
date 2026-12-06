/**
 * Quantile by linear interpolation between closest ranks ("type 7"; PLAN.md §4):
 * for sorted `x[0..n−1]`, `h = (n−1)q`, `Q = x[⌊h⌋] + (h − ⌊h⌋)(x[⌈h⌉] − x[⌊h⌋])`.
 * Empty input gives null.
 */
export function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const h = (sorted.length - 1) * q;
  const lower = Math.floor(h);
  const upper = Math.ceil(h);
  const low = sorted[lower];
  const high = sorted[upper];
  // Unreachable: 0 ≤ lower ≤ upper ≤ n − 1. The check satisfies the type checker.
  if (low === undefined || high === undefined) throw new RangeError('quantile index out of range');
  return low + (h - lower) * (high - low);
}

export const QUANTILES = { p50: 0.5, p75: 0.75, p90: 0.9 } as const;
export type QuantileKey = keyof typeof QUANTILES;

/** Selected quantiles (unrounded) plus the sample size. */
export type Distribution<K extends QuantileKey> = Record<K, number | null> & { readonly n: number };

export function distribution<K extends QuantileKey>(
  values: readonly number[],
  keys: readonly K[],
): Distribution<K> {
  const sorted = [...values].sort((a, b) => a - b);
  const stats = Object.fromEntries(keys.map((key) => [key, quantile(sorted, QUANTILES[key])]));
  // Object.fromEntries cannot express the key type; every key in `keys` was set above.
  return { ...(stats as Record<K, number | null>), n: sorted.length };
}

/** A share or rate with the size of the population it was computed over. */
export interface Rate {
  readonly value: number | null;
  readonly n: number;
}

export const rate = (count: number, n: number): Rate => ({ value: n === 0 ? null : count / n, n });

/**
 * Rounds half away from zero, symmetric for negative values. The `1 + EPSILON` factor makes
 * values such as 1.005, stored as 1.00499…, round up as a reader expects.
 */
export const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  const rounded =
    (Math.sign(value) * Math.round(Math.abs(value) * factor * (1 + Number.EPSILON))) / factor;
  return rounded === 0 ? 0 : rounded; // never -0
};

export const roundOrNull = (value: number | null, digits: number): number | null =>
  value === null ? null : round(value, digits);
