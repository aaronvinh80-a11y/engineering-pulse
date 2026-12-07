import { DEFAULT_RANGE_DAYS, MAX_RANGE_DAYS } from '@engineering-pulse/shared';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A period of whole UTC days, both ends inclusive, as the API takes it. */
export interface Range {
  readonly from: string;
  readonly to: string;
}

export const PRESET_DAYS = [7, DEFAULT_RANGE_DAYS, 90] as const;

export const formatDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);

/** The `days` days ending yesterday (UTC), like the API's default period. */
export function presetRange(days: number, now: Date): Range {
  const today = dayStart(formatDay(now.getTime()));
  return { from: formatDay(today - days * DAY_MS), to: formatDay(today - DAY_MS) };
}

export const rangeDays = ({ from, to }: Range): number =>
  Math.round((dayStart(to) - dayStart(from)) / DAY_MS) + 1;

/** The API's range rules, checked before a request so the form can explain them. */
export function rangeProblem(range: Range, now: Date): string | null {
  const valid = /^\d{4}-\d{2}-\d{2}$/;
  if (!valid.test(range.from) || !valid.test(range.to)) return 'Choose both dates.';
  if (range.from > range.to) return 'The start date is after the end date.';
  if (range.to > formatDay(now.getTime())) return 'The end date is in the future.';
  const days = rangeDays(range);
  if (days > MAX_RANGE_DAYS)
    return `A period can be at most ${MAX_RANGE_DAYS} days (this is ${days}).`;
  return null;
}
