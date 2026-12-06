import { issueFacts } from '../metrics/issues.js';
import { pullRequestFacts } from '../metrics/pull-requests.js';
import type { Dataset } from '../metrics/types.js';
import { DAY_MS, type Period } from '../metrics/window.js';

/**
 * Live reconciliation of our counts against GitHub Search `total_count` (PLAN.md §9). Counts
 * are compared with bots included, since search includes them.
 */

export const RECONCILED_METRICS = [
  'prsOpened',
  'prsMerged',
  'issuesOpened',
  'issuesClosed',
] as const;
export type ReconciledMetric = (typeof RECONCILED_METRICS)[number];

export function searchQueries(repo: string, period: Period): Record<ReconciledMetric, string> {
  // Search ranges are inclusive and GitHub timestamps have whole seconds, so this equals the
  // half-open window [from 00:00, to + 1 day 00:00).
  const range = `${period.from}T00:00:00+00:00..${period.to}T23:59:59+00:00`;
  return {
    prsOpened: `repo:${repo} is:pr created:${range}`,
    prsMerged: `repo:${repo} is:pr is:merged merged:${range}`,
    issuesOpened: `repo:${repo} is:issue created:${range}`,
    issuesClosed: `repo:${repo} is:issue closed:${range}`,
  };
}

/** Our counts for the period, from an unfiltered (bots included) dataset. */
export function ourCounts(dataset: Dataset, period: Period): Record<ReconciledMetric, number> {
  const prs = pullRequestFacts(dataset.pullRequests, period.window);
  const issues = issueFacts(dataset.issues, period.window);
  return {
    prsOpened: prs.opened,
    prsMerged: prs.merged,
    issuesOpened: issues.opened,
    issuesClosed: issues.closed,
  };
}

export interface SearchCount {
  readonly totalCount: number;
  readonly incompleteResults: boolean;
}

export type RowStatus = 'match' | 'explained' | 'mismatch';

export interface ReconciliationRow {
  readonly metric: ReconciledMetric;
  readonly ours: number;
  readonly github: number;
  readonly difference: number;
  readonly status: RowStatus;
  readonly note: string;
}

/** Search may not have indexed recent activity yet (PLAN.md §9). */
export const INDEXING_DELAY_MS = DAY_MS;

export function reconcile(
  metric: ReconciledMetric,
  ours: number,
  search: SearchCount,
  context: { readonly periodEnd: number; readonly now: number },
): ReconciliationRow {
  const difference = ours - search.totalCount;
  const base = { metric, ours, github: search.totalCount, difference };
  if (difference === 0) return { ...base, status: 'match', note: '' };
  if (search.incompleteResults) {
    return { ...base, status: 'explained', note: 'GitHub reported incomplete_results (timeout)' };
  }
  if (context.now - context.periodEnd < INDEXING_DELAY_MS) {
    return { ...base, status: 'explained', note: 'period ends within 24 h: search indexing delay' };
  }
  return { ...base, status: 'mismatch', note: 'unexplained' };
}

export const KNOWN_DIFFERENCES = [
  'Search can lag recent activity (indexing delay); periods ending within 24 h are flagged.',
  'Search may time out and report incomplete_results; only total_count is used.',
  'Both sources describe the current state: a reopened item counts at its latest close, or ' +
    'not at all while open again.',
  'Both sides include bots and drafts.',
];

export function formatReport(
  header: readonly string[],
  rows: readonly ReconciliationRow[],
): string {
  const table = [
    ['metric', 'ours', 'github', 'diff', 'status', 'note'],
    ...rows.map((row) => [
      row.metric,
      String(row.ours),
      String(row.github),
      String(row.difference),
      row.status,
      row.note,
    ]),
  ];
  const widths = table[0]?.map((_, column) =>
    Math.max(...table.map((cells) => cells[column]?.length ?? 0)),
  );
  const lines = table.map((cells) =>
    cells
      .map((cell, column) => cell.padEnd(widths?.[column] ?? 0))
      .join('  ')
      .trimEnd(),
  );
  return [
    ...header,
    '',
    ...lines,
    '',
    'Known differences:',
    ...KNOWN_DIFFERENCES.map((line) => `- ${line}`),
    '',
  ].join('\n');
}
