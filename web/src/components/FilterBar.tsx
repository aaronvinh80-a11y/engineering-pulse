import { useState } from 'react';
import { PRESET_DAYS, presetRange, type Range, rangeDays, rangeProblem } from '../lib/range';
import { Button } from './ui';

/** Repository, period and bot filter: one row above everything they scope. */
export function FilterBar({
  repos,
  repo,
  onRepo,
  range,
  onRange,
  includeBots,
  onIncludeBots,
  now,
}: {
  repos: readonly string[];
  repo: string;
  onRepo: (repo: string) => void;
  range: Range;
  onRange: (range: Range) => void;
  includeBots: boolean;
  onIncludeBots: (value: boolean) => void;
  now: Date;
}) {
  const [draft, setDraft] = useState<Range>(range);
  const presetActive = (days: number) => {
    const preset = presetRange(days, now);
    return preset.from === range.from && preset.to === range.to;
  };
  const custom = !PRESET_DAYS.some(presetActive);
  const problem = rangeProblem(draft, now);

  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-xs text-ink-2">
        Repository
        <select
          value={repo}
          onChange={(event) => {
            onRepo(event.target.value);
          }}
          className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink"
        >
          {repos.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-xs text-ink-2">Period (UTC, ending yesterday)</legend>
        <div className="flex gap-1">
          {PRESET_DAYS.map((days) => (
            <Button
              key={days}
              pressed={presetActive(days)}
              onClick={() => {
                const next = presetRange(days, now);
                setDraft(next);
                onRange(next);
              }}
            >
              {days} days
            </Button>
          ))}
        </div>
      </fieldset>

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (problem === null) onRange(draft);
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          From
          <input
            type="date"
            value={draft.from}
            onChange={(event) => {
              setDraft({ ...draft, from: event.target.value });
            }}
            className="rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          To
          <input
            type="date"
            value={draft.to}
            onChange={(event) => {
              setDraft({ ...draft, to: event.target.value });
            }}
            className="rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink"
          />
        </label>
        <button
          type="submit"
          disabled={problem !== null}
          aria-pressed={custom}
          className={`rounded-md border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${custom ? 'border-transparent bg-ink text-surface' : 'border-line bg-surface'}`}
        >
          Apply
        </button>
      </form>

      <label className="flex items-center gap-2 pb-1.5 text-sm">
        <input
          type="checkbox"
          checked={includeBots}
          onChange={(event) => {
            onIncludeBots(event.target.checked);
          }}
        />
        Include bots
      </label>

      <p className="w-full text-xs text-ink-2" aria-live="polite">
        {problem ??
          `${range.from} to ${range.to} (${rangeDays(range)} days), compared with the ${rangeDays(range)} days before.`}
      </p>
    </div>
  );
}
