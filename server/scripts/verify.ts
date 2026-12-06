/**
 * npm run verify -- --repo fastify/fastify [--from YYYY-MM-DD] [--to YYYY-MM-DD]
 *
 * Live GitHub: compares our counts for a period with GitHub Search. Reads the database only;
 * the period must lie inside the synced coverage. Exit codes: 0 all match or are explained,
 * 1 unexplained mismatch, 2 usage, configuration or coverage error.
 */
import { parseArgs } from 'node:util';
import { DaySchema, DEFAULT_RANGE_DAYS, MAX_RANGE_DAYS } from '@engineering-pulse/shared';
import BetterSqlite3 from 'better-sqlite3';
import { z } from 'zod';
import { loadConfig } from '../src/config.js';
import { AnalyticsStore } from '../src/db/analytics-store.js';
import { GitHubStore } from '../src/db/github-store.js';
import { apiUrl, GitHubClient } from '../src/github/client.js';
import { resolvePeriod } from '../src/metrics/window.js';
import { toIsoTimestamp } from '../src/time.js';
import {
  formatReport,
  ourCounts,
  RECONCILED_METRICS,
  reconcile,
  searchQueries,
} from '../src/verify/reconcile.js';

const SearchResponseSchema = z.object({
  total_count: z.number().int().nonnegative(),
  incomplete_results: z.boolean(),
});

class UsageError extends Error {}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { repo: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } },
  });
  if (values.repo === undefined || !/^[\w.-]+\/[\w.-]+$/.test(values.repo)) {
    throw new UsageError('--repo owner/name is required');
  }
  for (const day of [values.from, values.to]) {
    if (day !== undefined && !DaySchema.safeParse(day).success) {
      throw new UsageError(`invalid date: ${day} (expected YYYY-MM-DD)`);
    }
  }
  const now = new Date();
  const resolution = resolvePeriod(values, now, {
    defaultDays: DEFAULT_RANGE_DAYS,
    maxDays: MAX_RANGE_DAYS,
  });
  if (!resolution.ok) throw new UsageError(resolution.message);
  const { period } = resolution;

  const config = loadConfig(process.env);
  const db = new BetterSqlite3(config.databasePath, { readonly: true, fileMustExist: true });
  try {
    const repo = new GitHubStore(db).findRepository(values.repo);
    if (repo === undefined || repo.historyStart === null || repo.completeThrough === null) {
      throw new UsageError(`${values.repo} has not been synced into ${config.databasePath}`);
    }
    if (
      period.window.start < Date.parse(repo.historyStart) ||
      period.window.end > Date.parse(repo.completeThrough)
    ) {
      throw new UsageError(
        `${period.from}..${period.to} is outside the synced coverage ` +
          `(${repo.historyStart} to ${repo.completeThrough}); sync first or pick another period`,
      );
    }

    const dataset = new AnalyticsStore(db).loadDataset(
      repo.id,
      toIsoTimestamp(new Date(period.window.start)),
      toIsoTimestamp(new Date(period.window.end)),
    );
    const ours = ourCounts(dataset, period);
    const queries = searchQueries(repo.fullName, period);
    const client = new GitHubClient({ token: config.githubToken });

    const rows = [];
    for (const metric of RECONCILED_METRICS) {
      const response = await client.get(
        apiUrl(['search', 'issues'], { q: queries[metric], per_page: 1 }),
      );
      if (response.notModified) throw new Error('unexpected 304 from search');
      const search = SearchResponseSchema.parse(response.body);
      rows.push(
        reconcile(
          metric,
          ours[metric],
          { totalCount: search.total_count, incompleteResults: search.incomplete_results },
          { periodEnd: period.window.end, now: now.getTime() },
        ),
      );
    }

    process.stdout.write(
      formatReport(
        [
          'Live GitHub reconciliation (npm run verify)',
          `repo: ${repo.fullName}   period: ${period.from}..${period.to} (${period.days} days, UTC)`,
          `run at: ${now.toISOString()}   coverage: ${repo.historyStart} to ${repo.completeThrough}`,
          'counts include bots; GitHub figures are search total_count',
          ...RECONCILED_METRICS.map((metric) => `query ${metric}: ${queries[metric]}`),
        ],
        rows,
      ),
    );
    return rows.some((row) => row.status === 'mismatch') ? 1 : 0;
  } finally {
    db.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Config and GitHub errors carry sanitized messages; tokens are never part of them.
    console.error(`verify: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  },
);
