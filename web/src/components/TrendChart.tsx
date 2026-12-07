import { LOW_SAMPLE_N, type TrendBucket } from '@engineering-pulse/shared';
import { useState } from 'react';
import {
  CartesianGrid,
  type DotItemDotProps,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from 'recharts';
import { shortDay } from '../lib/format';
import { Button, Card } from './ui';

export interface Series {
  readonly label: string;
  /** A palette role, e.g. `var(--series-1)`; slots are assigned in fixed order. */
  readonly color: string;
  /** `null` when the week had nothing to measure: drawn as a gap, never as zero. */
  readonly value: (bucket: TrendBucket) => number | null;
  /** For a median: how many values it rests on. Weeks below LOW_SAMPLE_N are marked. */
  readonly n?: (bucket: TrendBucket) => number;
}

interface Row {
  readonly from: string;
  readonly bucket: TrendBucket;
  readonly [series: `s${number}`]: number | null;
}

const weekLabel = (bucket: TrendBucket) =>
  `Week of ${shortDay(bucket.from)}${bucket.partial ? ` (partial, ${bucket.days} days)` : ''}`;

/** True when the week's value for `series` is a median over too few values to trust. */
const lowSample = (series: Series, bucket: TrendBucket): boolean =>
  series.n !== undefined && series.value(bucket) !== null && series.n(bucket) < LOW_SAMPLE_N;

/** "(n = 4, small sample)" for a median series; nothing for counts. */
function sampleNote(series: Series, bucket: TrendBucket): string {
  if (series.n === undefined || series.value(bucket) === null) return '';
  return ` (n = ${String(series.n(bucket))}${lowSample(series, bucket) ? ', small sample' : ''})`;
}

function LineKey({ color }: { color: string }) {
  return (
    <svg width="14" height="8" aria-hidden="true" className="shrink-0">
      <line x1="0" y1="4" x2="14" y2="4" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Weekly trend lines for one unit. Measures with different units go in separate charts: one
 * axis per chart. A legend appears for two or more series; the title names a single series.
 */
export function TrendChart({
  title,
  buckets,
  series,
  format,
  dimmed,
}: {
  title: string;
  buckets: readonly TrendBucket[];
  series: readonly Series[];
  format: (value: number) => string;
  dimmed: boolean;
}) {
  const [table, setTable] = useState(false);
  const rows: Row[] = buckets.map((bucket) => ({
    from: bucket.from,
    bucket,
    ...Object.fromEntries(series.map((s, i) => [`s${i}`, s.value(bucket)])),
  }));

  const tooltip = ({ active, label }: TooltipContentProps) => {
    const row = rows.find((r) => r.from === label);
    if (!active || row === undefined) return null;
    return (
      <div className="rounded-md border border-line bg-surface px-3 py-2 text-xs shadow-sm">
        <div className="mb-1 text-ink-2">{weekLabel(row.bucket)}</div>
        {series.map((s, i) => {
          const value = row[`s${i}`] ?? null;
          return (
            <div key={s.label} className="flex items-center gap-2">
              <LineKey color={s.color} />
              <span className="font-semibold tabular-nums">
                {value === null ? 'no data' : format(value)}
              </span>
              <span className="text-ink-2">
                {s.label}
                {sampleNote(s, row.bucket)}
              </span>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <Card
      title={title}
      dimmed={dimmed}
      action={
        <Button
          onClick={() => {
            setTable(!table);
          }}
          pressed={table}
        >
          Table
        </Button>
      }
    >
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-4 text-xs text-ink-2" aria-label="Legend">
          {series.map((s) => (
            <li key={s.label} className="flex items-center gap-1.5">
              <LineKey color={s.color} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {table ? (
        <table className="w-full text-left text-xs">
          <thead className="text-ink-2">
            <tr>
              <th className="py-1 font-medium">Week</th>
              {series.map((s) => (
                <th key={s.label} className="py-1 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((row) => (
              <tr key={row.from} className="border-t border-line">
                <td className="py-1">{weekLabel(row.bucket)}</td>
                {series.map((s, i) => {
                  const value = row[`s${i}`] ?? null;
                  return (
                    <td key={s.label} className="py-1 text-right">
                      {value === null ? '—' : format(value)}
                      <span className="text-ink-2">{sampleNote(s, row.bucket)}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="h-56" role="img" aria-label={`${title}: line chart; use Table for values`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis
                dataKey="from"
                tickFormatter={shortDay}
                stroke="var(--axis)"
                tick={{ fill: 'var(--ink-2)', fontSize: 12 }}
                tickLine={false}
              />
              <YAxis
                width={48}
                stroke="var(--axis)"
                tick={{ fill: 'var(--ink-2)', fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
              />
              <Tooltip content={tooltip} cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }} />
              {series.map((s, i) => (
                <Line
                  key={s.label}
                  dataKey={`s${i}`}
                  name={s.label}
                  type="linear"
                  stroke={s.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  // Open circles mark weeks whose median rests on too few PRs to read as a trend.
                  dot={(props: DotItemDotProps) => {
                    const row = rows[props.index];
                    const key = `${s.label}-${String(props.index)}`;
                    if (row === undefined || !lowSample(s, row.bucket)) return <g key={key} />;
                    return (
                      <circle
                        key={key}
                        cx={props.cx}
                        cy={props.cy}
                        r={4}
                        fill="var(--surface)"
                        stroke={s.color}
                        strokeWidth={2}
                      />
                    );
                  }}
                  activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2, fill: s.color }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      {buckets.some((bucket) => series.some((s) => lowSample(s, bucket))) && (
        <p className="mt-2 text-xs text-ink-2">
          {table ? 'Weeks marked “small sample”' : 'Open circles mark weeks'} where a median rests
          on fewer than {LOW_SAMPLE_N} PRs: read them as individual PRs, not a trend.
        </p>
      )}
    </Card>
  );
}
