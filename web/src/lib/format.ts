const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export const formatCount = (value: number): string => integer.format(value);

/** Hours as the API gives them (one decimal); `null` means there was nothing to measure. */
export const formatHours = (value: number | null): string =>
  value === null ? '—' : `${oneDecimal.format(value)} h`;

export const formatPercent = (fraction: number | null): string =>
  fraction === null ? '—' : `${oneDecimal.format(fraction * 100)}%`;

/** Which direction of change is an improvement for a metric. */
export type Better = 'up' | 'down' | 'neither';
export type Tone = 'good' | 'bad' | 'neutral';

export interface DeltaView {
  readonly text: string;
  readonly tone: Tone;
  readonly arrow: '▲' | '▼' | '';
}

/**
 * The change from the previous period: the relative change when the previous value is above zero,
 * otherwise the absolute change. Tone combines direction with whether up is good.
 */
export function deltaView(
  current: number | null,
  previous: number | null,
  deltaPct: number | null,
  better: Better,
  unit: '' | ' h' = '',
): DeltaView | null {
  if (current === null || previous === null) return null;
  const delta = current - previous;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  const magnitude =
    deltaPct === null
      ? `${unit === '' ? formatCount(Math.abs(delta)) : oneDecimal.format(Math.abs(delta))}${unit}`
      : `${oneDecimal.format(Math.abs(deltaPct))}%`;
  const arrow = delta > 0 ? '▲' : delta < 0 ? '▼' : '';
  const improved = better === 'up' ? delta > 0 : better === 'down' ? delta < 0 : null;
  const tone: Tone = delta === 0 || improved === null ? 'neutral' : improved ? 'good' : 'bad';
  return { text: `${sign}${magnitude}`, tone, arrow };
}

/** `2026-11-09` → `Nov 9`, for axis ticks and table rows. */
export function shortDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** An ISO timestamp as a short UTC date and time. */
export function shortTimestamp(iso: string): string {
  return `${new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  })} UTC`;
}
