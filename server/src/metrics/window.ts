export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** A half-open UTC interval `[start, end)` in epoch milliseconds. */
export interface Window {
  readonly start: number;
  readonly end: number;
}

/** A period of whole UTC days: `from` and `to` are inclusive `YYYY-MM-DD` dates. */
export interface Period {
  readonly from: string;
  readonly to: string;
  readonly days: number;
  readonly window: Window;
}

/** Epoch milliseconds of `YYYY-MM-DD` at 00:00 UTC. The caller has validated the format. */
export const dayStart = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);

export const formatDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** True when `t` lies in the half-open window: `start ≤ t < end`. */
export const inWindow = (t: number | null, window: Window): boolean =>
  t !== null && t >= window.start && t < window.end;

export function periodOf(start: number, days: number): Period {
  const end = start + days * DAY_MS;
  return { from: formatDay(start), to: formatDay(end - DAY_MS), days, window: { start, end } };
}

/** The period of equal length that ends where `period` starts. */
export const previousPeriod = (period: Period): Period =>
  periodOf(period.window.start - period.days * DAY_MS, period.days);

/** 7-day buckets aligned to the period start; the last one is shorter if needed. */
export function weeklyBuckets(period: Period): Period[] {
  const buckets: Period[] = [];
  for (let start = period.window.start; start < period.window.end; start += 7 * DAY_MS) {
    const days = Math.min(7, (period.window.end - start) / DAY_MS);
    buckets.push(periodOf(start, days));
  }
  return buckets;
}

export type PeriodResolution =
  | { readonly ok: true; readonly period: Period; readonly partial: boolean }
  | { readonly ok: false; readonly message: string };

/**
 * Applies the defaults and rules of PLAN.md §3: `to` defaults to yesterday (UTC) and may not be
 * after today; `from` defaults to `to − (defaultDays − 1)`; `from ≤ to`; at most `maxDays`.
 */
export function resolvePeriod(
  input: { readonly from?: string | undefined; readonly to?: string | undefined },
  now: Date,
  limits: { readonly defaultDays: number; readonly maxDays: number },
): PeriodResolution {
  const today = dayStart(formatDay(now.getTime()));
  const end = (input.to === undefined ? today - DAY_MS : dayStart(input.to)) + DAY_MS;
  if (end > today + DAY_MS) {
    return { ok: false, message: '`to` must not be after today (UTC)' };
  }
  const start = input.from === undefined ? end - limits.defaultDays * DAY_MS : dayStart(input.from);
  if (start >= end) {
    return { ok: false, message: '`from` must not be after `to`' };
  }
  const days = (end - start) / DAY_MS;
  if (days > limits.maxDays) {
    return { ok: false, message: `The period may be at most ${limits.maxDays} days long` };
  }
  return { ok: true, period: periodOf(start, days), partial: end > today };
}
