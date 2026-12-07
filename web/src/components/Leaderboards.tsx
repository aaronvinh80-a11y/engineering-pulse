import type { LeaderboardsData } from '@engineering-pulse/shared';
import { formatCount } from '../lib/format';
import { Card } from './ui';

function Table({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly [string, ...number[]])[];
}) {
  if (rows.length === 0) return <p className="text-sm text-ink-2">Nobody in this period.</p>;
  return (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead className="text-xs text-ink-2">
        <tr>
          {columns.map((column, i) => (
            <th key={column} className={`py-1 font-medium ${i > 0 ? 'text-right' : ''}`}>
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map(([login, ...values]) => (
          <tr key={login} className="border-t border-line">
            <td className="py-1">{login}</td>
            {values.map((value, i) => (
              <td key={columns[i + 1]} className="py-1 text-right">
                {formatCount(value)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Leaderboards({ data, dimmed }: { data: LeaderboardsData; dimmed: boolean }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card title="Top authors (merged PRs)" dimmed={dimmed}>
        <Table
          caption="Top authors by merged PRs"
          columns={['Author', 'Merged PRs']}
          rows={data.topAuthors.map((a) => [a.login, a.prsMerged] as const)}
        />
      </Card>
      <Card title="Top reviewers" dimmed={dimmed}>
        <Table
          caption="Top reviewers by reviews submitted"
          columns={['Reviewer', 'Reviews', 'Approvals', 'Changes requested', 'PRs']}
          rows={data.topReviewers.map(
            (r) => [r.login, r.reviews, r.approvals, r.changesRequested, r.prsReviewed] as const,
          )}
        />
      </Card>
    </div>
  );
}
