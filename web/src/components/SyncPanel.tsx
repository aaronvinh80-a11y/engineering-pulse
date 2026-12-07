import type { RepositoryListResponse, SyncRunResponse } from '@engineering-pulse/shared';
import { useEffect, useState } from 'react';
import { type ApiError, getSync, startSync, toApiError } from '../api';
import { shortTimestamp } from '../lib/format';
import { Banner, Button } from './ui';

type Repository = RepositoryListResponse['repositories'][number];

const POLL_MS = 3000;

/**
 * Coverage of the selected repository and a button to sync it. A running sync is polled until
 * it finishes; `onSynced` then reloads everything. The API key, when one is needed, stays in
 * memory only.
 */
export function SyncPanel({
  repo,
  summary,
  apiKey,
  onApiKey,
  onSynced,
}: {
  repo: string;
  summary: Repository | undefined;
  apiKey: string;
  onApiKey: (key: string) => void;
  onSynced: () => void;
}) {
  const [run, setRun] = useState<SyncRunResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const running = run?.status === 'running';

  useEffect(() => {
    if (run?.status !== 'running') return;
    const timer = setTimeout(() => {
      getSync(run.id).then(
        (next) => {
          setRun(next);
          if (next.status !== 'running') onSynced();
        },
        (e: unknown) => {
          setError(toApiError(e));
        },
      );
    }, POLL_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [run, onSynced]);

  const start = () => {
    setError(null);
    startSync(repo, apiKey).then(setRun, (e: unknown) => {
      setError(toApiError(e));
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-ink-2">
          {summary?.completeThrough
            ? `Data from ${summary.historyStart?.slice(0, 10) ?? '?'} to ${shortTimestamp(summary.completeThrough)}`
            : 'Not synced yet'}
          {summary?.lastSync?.status === 'failed' && ' · last sync failed'}
        </span>
        <Button onClick={start} disabled={running}>
          {running ? 'Syncing…' : 'Sync now'}
        </Button>
        {running && (
          <span className="text-xs text-ink-2" aria-live="polite">
            {run.stage === null ? 'Starting' : `Stage: ${run.stage}`}. A first sync of a busy
            repository takes a few minutes.
          </span>
        )}
      </div>
      {run?.status === 'failed' && (
        <Banner tone="error">
          The sync failed ({run.error?.code ?? 'UNKNOWN'}): {run.error?.message ?? ''}. Data from
          the last successful sync is still shown.
        </Banner>
      )}
      {error?.status === 401 && (
        <ApiKeyPrompt apiKey={apiKey} onApiKey={onApiKey} onSubmit={start} action="start a sync" />
      )}
      {error !== null && error.status !== 401 && <Banner tone="error">{error.message}</Banner>}
    </div>
  );
}

export function ApiKeyPrompt({
  apiKey,
  onApiKey,
  onSubmit,
  action,
}: {
  apiKey: string;
  onApiKey: (key: string) => void;
  onSubmit: () => void;
  action: string;
}) {
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-ink-2">
        This server requires its API key to {action}.
        <input
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(event) => {
            onApiKey(event.target.value);
          }}
          className="rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink"
        />
      </label>
      <button
        type="submit"
        className="rounded-md border border-line bg-surface px-3 py-1.5 font-medium"
        disabled={apiKey === ''}
      >
        Continue
      </button>
    </form>
  );
}
