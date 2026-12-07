import { DEFAULT_RANGE_DAYS, RepoParamsSchema } from '@engineering-pulse/shared';
import { useCallback, useState } from 'react';
import { api, type ApiError, type Filters, schemas } from './api';
import { FilterBar } from './components/FilterBar';
import { InsightPanel } from './components/InsightPanel';
import { KpiRow } from './components/KpiRow';
import { Leaderboards } from './components/Leaderboards';
import { SyncPanel } from './components/SyncPanel';
import { TrendChart } from './components/TrendChart';
import { Banner, Card } from './components/ui';
import { formatCount, formatHours } from './lib/format';
import { presetRange, type Range } from './lib/range';
import { useApi } from './lib/use-api';

/** Missing data is an expected state with a next step, not a failure. */
const toneOf = (error: ApiError) =>
  error.code === 'REPO_NOT_SYNCED' || error.code === 'RANGE_NOT_SYNCED' ? 'info' : 'error';

/** What to tell the reader for an error that stops the analytics from loading. */
function explain(error: ApiError): string {
  switch (error.code) {
    case 'REPO_NOT_SYNCED':
      return 'This repository has not been synced yet. Use “Sync now” above.';
    case 'RANGE_NOT_SYNCED':
      return `${error.message}. Choose a later period, or sync more history.`;
    default:
      return error.message;
  }
}

function isRepoName(value: string): boolean {
  const [owner, repo, extra] = value.trim().split('/');
  return extra === undefined && RepoParamsSchema.safeParse({ owner, repo }).success;
}

function AddRepository({ onAdd }: { onAdd: (repo: string) => void }) {
  const [value, setValue] = useState('fastify/fastify');
  const valid = isRepoName(value);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onAdd(value.trim());
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-ink-2">
        Public repository (owner/name)
        <input
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
          }}
          className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink"
        />
      </label>
      <button
        type="submit"
        disabled={!valid}
        className="rounded-md border border-line bg-surface px-3 py-1.5 text-sm font-medium disabled:opacity-50"
      >
        Add
      </button>
    </form>
  );
}

export function App() {
  const [now] = useState(() => new Date());
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [range, setRange] = useState<Range>(() => presetRange(DEFAULT_RANGE_DAYS, now));
  const [includeBots, setIncludeBots] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const reload = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  const repos = useApi(api.repositories(), schemas.repositories, version);
  const synced = repos.data?.repositories ?? [];
  const names = [...new Set([...synced.map((r) => r.repo), ...added])];
  const repo = selected ?? names[0] ?? null;
  const filters: Filters | null = repo === null ? null : { repo, range, includeBots };

  const metrics = useApi(filters && api.metrics(filters), schemas.metrics, version);
  const trends = useApi(filters && api.trends(filters), schemas.trends, version);
  const leaderboards = useApi(filters && api.leaderboards(filters), schemas.leaderboards, version);
  const meta = metrics.data?.meta ?? trends.data?.meta;

  const add = (name: string) => {
    setAdded((list) => (list.includes(name) ? list : [...list, name]));
    setSelected(name);
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Engineering Pulse</h1>
          <p className="text-sm text-ink-2">
            Pull request, review and issue flow, compared with the previous period.
          </p>
        </div>
        {names.length > 0 && <AddRepository onAdd={add} />}
      </header>

      {repos.error !== undefined && <Banner tone="error">{repos.error.message}</Banner>}

      {repos.data !== undefined && names.length === 0 && (
        <Card title="Get started">
          <p className="mb-3 text-sm text-ink-2">
            No repository has been synced yet. Add a public repository, then sync it.
          </p>
          <AddRepository onAdd={add} />
        </Card>
      )}

      {filters !== null && (
        <>
          <FilterBar
            repos={names}
            repo={filters.repo}
            onRepo={setSelected}
            range={range}
            onRange={setRange}
            includeBots={includeBots}
            onIncludeBots={setIncludeBots}
            now={now}
          />
          <SyncPanel
            repo={filters.repo}
            summary={synced.find((r) => r.repo === filters.repo)}
            apiKey={apiKey}
            onApiKey={setApiKey}
            onSynced={reload}
          />

          {metrics.error !== undefined && (
            <Banner tone={toneOf(metrics.error)}>{explain(metrics.error)}</Banner>
          )}
          {meta?.warnings.map((warning) => (
            <Banner key={warning} tone="warning">
              {warning}
            </Banner>
          ))}
          {meta !== undefined && meta.excludedBotRecords > 0 && (
            <p className="text-xs text-ink-2">
              {formatCount(meta.excludedBotRecords)} bot records are left out of this period.
            </p>
          )}

          {metrics.loading && metrics.data === undefined && (
            <p className="text-sm text-ink-2" aria-live="polite">
              Loading metrics…
            </p>
          )}
          {metrics.data !== undefined && (
            <div className={metrics.loading ? 'opacity-50 transition-opacity' : ''}>
              <KpiRow data={metrics.data.data} days={metrics.data.meta.period.days} />
            </div>
          )}

          {trends.data !== undefined && (
            <div className="grid gap-3 lg:grid-cols-3">
              <TrendChart
                title="PRs opened and merged per week"
                buckets={trends.data.data.buckets}
                series={[
                  { label: 'Opened', color: 'var(--series-1)', value: (b) => b.prsOpened },
                  { label: 'Merged', color: 'var(--series-2)', value: (b) => b.prsMerged },
                ]}
                format={formatCount}
                dimmed={trends.loading}
              />
              <TrendChart
                title="Median hours per week"
                buckets={trends.data.data.buckets}
                series={[
                  {
                    label: 'Cycle time',
                    color: 'var(--series-1)',
                    value: (b) => b.cycleTimeHours.p50,
                    n: (b) => b.cycleTimeHours.n,
                  },
                  {
                    label: 'Time to first review',
                    color: 'var(--series-2)',
                    value: (b) => b.timeToFirstReviewHours.p50,
                    n: (b) => b.timeToFirstReviewHours.n,
                  },
                ]}
                format={formatHours}
                dimmed={trends.loading}
              />
              <TrendChart
                title="Reviews submitted per week"
                buckets={trends.data.data.buckets}
                series={[
                  { label: 'Reviews', color: 'var(--series-1)', value: (b) => b.reviewsSubmitted },
                ]}
                format={formatCount}
                dimmed={trends.loading}
              />
            </div>
          )}
          {trends.error !== undefined && metrics.error === undefined && (
            <Banner tone={toneOf(trends.error)}>{explain(trends.error)}</Banner>
          )}

          {leaderboards.data !== undefined && (
            <Leaderboards data={leaderboards.data.data} dimmed={leaderboards.loading} />
          )}

          {metrics.data !== undefined && (
            <InsightPanel filters={filters} apiKey={apiKey} onApiKey={setApiKey} />
          )}
        </>
      )}

      <footer className="pt-2 text-xs text-ink-2">
        Numbers come from data synced from GitHub; see the README for definitions and limitations.
      </footer>
    </div>
  );
}
