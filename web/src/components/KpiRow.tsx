import { LOW_SAMPLE_N, type MetricsData } from '@engineering-pulse/shared';
import { type Better, deltaView, formatCount, formatHours, type Tone } from '../lib/format';

/** The part of a distribution comparison a tile shows; every duration metric has it. */
interface MedianComparison {
  readonly current: { readonly p50: number | null; readonly n: number };
  readonly previous: { readonly p50: number | null; readonly n: number };
  readonly deltaPct: { readonly p50: number | null };
}

const TONE: Record<Tone, string> = { good: 'text-good', bad: 'text-bad', neutral: 'text-ink-2' };

interface Tile {
  readonly label: string;
  readonly value: string;
  readonly current: number | null;
  readonly previous: number | null;
  readonly deltaPct: number | null;
  readonly better: Better;
  readonly hours?: boolean;
  /** What a median is taken over, e.g. "merged PRs", shown with its sample size. */
  readonly population?: {
    readonly n: number;
    readonly previousN: number;
    readonly of: string;
  };
}

function StatTile({ tile, days }: { tile: Tile; days: number }) {
  const delta = deltaView(
    tile.current,
    tile.previous,
    tile.deltaPct,
    tile.better,
    tile.hours === true ? ' h' : '',
  );
  return (
    <div className="rounded-lg border border-line bg-surface p-3">
      <div className="text-xs text-ink-2">{tile.label}</div>
      <div className="mt-1 text-2xl font-semibold">{tile.value}</div>
      <div className="mt-1 text-xs">
        {delta === null ? (
          <span className="text-ink-2">No comparison</span>
        ) : (
          <>
            <span className={`font-medium ${TONE[delta.tone]}`}>
              <span aria-hidden="true">{delta.arrow} </span>
              {delta.text}
            </span>
            <span className="text-ink-2"> vs previous {days} days</span>
          </>
        )}
      </div>
      {tile.population !== undefined && (
        <div className="mt-1 text-xs text-ink-2">
          Over {formatCount(tile.population.n)} {tile.population.of}
          {tile.population.n < LOW_SAMPLE_N
            ? ' · small sample'
            : tile.population.previousN < LOW_SAMPLE_N && ' · previous period has a small sample'}
        </div>
      )}
    </div>
  );
}

/** The headline numbers: one stat tile each, current period vs the previous one. */
export function KpiRow({ data, days }: { data: MetricsData; days: number }) {
  const pr = data.pullRequests;
  const count = (label: string, c: MetricsData['reviews']['reviewsSubmitted'], better: Better) => ({
    label,
    value: formatCount(c.current),
    current: c.current,
    previous: c.previous,
    deltaPct: c.deltaPct,
    better,
  });
  const median = (label: string, d: MedianComparison, of: string): Tile => ({
    label,
    value: formatHours(d.current.p50),
    current: d.current.p50,
    previous: d.previous.p50,
    deltaPct: d.deltaPct.p50,
    better: 'down',
    hours: true,
    population: { n: d.current.n, previousN: d.previous.n, of },
  });
  const tiles: Tile[] = [
    count('PRs merged', pr.prsMerged, 'up'),
    // Review timing covers merged PRs with a review before the merge (README, metric notes).
    median('Median cycle time', pr.cycleTimeHours, 'merged PRs'),
    median('Median time to first review', pr.timeToFirstReviewHours, 'reviewed merged PRs'),
    median('Median review to merge', pr.reviewToMergeHours, 'reviewed merged PRs'),
    count('Reviews submitted', data.reviews.reviewsSubmitted, 'up'),
    count('Awaiting first review', pr.awaitingFirstReview, 'down'),
    count('Open PRs', pr.openPrBacklog, 'down'),
    count('Issue net flow', data.issues.issueNetFlow, 'down'),
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {tiles.map((tile) => (
        <StatTile key={tile.label} tile={tile} days={days} />
      ))}
    </div>
  );
}
