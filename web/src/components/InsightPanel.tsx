import type { InsightData, InsightEvidence } from '@engineering-pulse/shared';
import { useState } from 'react';
import { type ApiError, type Filters, getInsight, toApiError } from '../api';
import { prOfFact, pullRequestUrl, splitPrReferences } from '../lib/pr-links';
import { ApiKeyPrompt } from './SyncPanel';
import { Banner, Button, Card } from './ui';

const DIRECTION = {
  increased: '▲ increased',
  decreased: '▼ decreased',
  flat: '■ flat',
  not_applicable: '',
} as const;

const CAP_REASON = {
  LOW_SAMPLE: 'small sample',
  SINGLE_SUPPORTING_FACT: 'one supporting fact',
  CONTRADICTING_EVIDENCE: 'contradicting evidence',
  INCOMPLETE_COVERAGE: 'incomplete data',
} as const;

function PrLink({ repo, number }: { repo: string; number: number }) {
  return (
    <a
      href={pullRequestUrl(repo, number)}
      target="_blank"
      rel="noopener noreferrer"
      className="text-accent underline underline-offset-2"
    >
      #{number}
    </a>
  );
}

/** Rendered insight text with PR references as links; everything else stays plain text. */
function Prose({ text, repo }: { text: string; repo: string }) {
  return (
    <>
      {splitPrReferences(text).map((segment, i) =>
        segment.kind === 'text' ? (
          <span key={i}>{segment.text}</span>
        ) : (
          <PrLink key={i} repo={repo} number={segment.number} />
        ),
      )}
    </>
  );
}

function Evidence({ items, repo }: { items: readonly InsightEvidence[]; repo: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5">
      {items.map((item) => {
        const pr = prOfFact(item.factId);
        return (
          <li
            key={item.factId}
            title={item.factId}
            className="rounded border border-line bg-page px-1.5 py-0.5 text-xs"
          >
            <span className="text-ink-2">{item.label}: </span>
            <span className="font-semibold">{item.display}</span>
            {item.n !== null && <span className="text-ink-2"> (n = {item.n})</span>}
            {item.lowSample && <span className="text-ink-2"> · small sample</span>}
            {pr !== null && (
              <>
                {' '}
                <PrLink repo={repo} number={pr} />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function InsightView({ data, repo }: { data: InsightData; repo: string }) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      {data.status === 'insufficient_data' ? (
        <Banner tone="info">
          Not enough data for a narrative:{' '}
          <Prose text={data.insufficientDataReason ?? ''} repo={repo} />
        </Banner>
      ) : (
        data.summary !== null && (
          <p className="text-base">
            <Prose text={data.summary} repo={repo} />
          </p>
        )
      )}

      {data.observations.length > 0 && (
        <div>
          <h3 className="mb-1 font-semibold">What the data shows</h3>
          <ul className="flex flex-col gap-2">
            {data.observations.map((o, i) => (
              <li key={i}>
                {o.direction !== 'not_applicable' && (
                  <span className="mr-2 text-xs text-ink-2">{DIRECTION[o.direction]}</span>
                )}
                <Prose text={o.text} repo={repo} />
                <Evidence items={o.evidence} repo={repo} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {data.hypotheses.length > 0 && (
        <div>
          <h3 className="mb-1 font-semibold">Possible explanations</h3>
          <ul className="flex flex-col gap-3">
            {data.hypotheses.map((h, i) => (
              <li key={i} className="rounded-md border border-line p-3">
                <p className="font-medium">
                  <Prose text={h.statement} repo={repo} />
                </p>
                <p className="mt-1 text-xs text-ink-2">
                  Evidence strength:{' '}
                  <span className="font-semibold text-ink">{h.confidence.level}</span> (
                  {h.confidence.score.toFixed(2)})
                  {h.confidence.capped &&
                    ` · lowered for ${h.confidence.capReasons.map((r) => CAP_REASON[r]).join(', ')}`}
                </p>
                <p className="mt-2">
                  <Prose text={h.rationale} repo={repo} />
                </p>
                <div className="mt-2 text-xs font-medium text-ink-2">Supporting evidence</div>
                <Evidence items={h.supportingEvidence} repo={repo} />
                {h.contradictingEvidence.length > 0 && (
                  <>
                    <div className="mt-2 text-xs font-medium text-ink-2">Against</div>
                    <Evidence items={h.contradictingEvidence} repo={repo} />
                  </>
                )}
                <div className="mt-2 text-xs font-medium text-ink-2">Other explanations</div>
                <ul className="list-disc pl-5">
                  {h.alternativeExplanations.map((a, j) => (
                    <li key={j}>
                      <Prose text={a} repo={repo} />
                    </li>
                  ))}
                </ul>
                <div className="mt-2 text-xs font-medium text-ink-2">How to check</div>
                <p>
                  <Prose text={h.howToVerify} repo={repo} />
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(data.caveats.length > 0 || data.dataCaveats.length > 0) && (
        <div>
          <h3 className="mb-1 font-semibold">Caveats</h3>
          <ul className="list-disc pl-5 text-ink-2">
            {[...data.caveats, ...data.dataCaveats].map((c, i) => (
              <li key={i}>
                <Prose text={c} repo={repo} />
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-xs text-ink-2">
        {data.confidenceNote}{' '}
        {data.source === 'model'
          ? `Written by ${data.versions.model ?? 'the model'} (effort ${data.versions.effort ?? '?'}) from server-computed facts; every number was filled in by the server.`
          : 'Decided by the server without calling the model.'}{' '}
        {data.cached ? 'Served from cache.' : ''}
      </p>
    </div>
  );
}

interface Result {
  readonly key: string;
  readonly data?: InsightData;
  readonly error?: ApiError;
}

/**
 * The LLM narrative for the current filters. It is requested only on demand, since a request
 * that misses the cache costs a model call. A result is shown only for the filters it was made
 * for.
 */
export function InsightPanel({
  filters,
  apiKey,
  onApiKey,
}: {
  filters: Filters;
  apiKey: string;
  onApiKey: (key: string) => void;
}) {
  const key = JSON.stringify(filters);
  const [result, setResult] = useState<Result | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const current = result?.key === key ? result : null;
  const loading = pending === key;

  const load = (refresh: boolean) => {
    setPending(key);
    getInsight(filters, refresh, apiKey).then(
      (response) => {
        setResult({ key, data: response.data });
        setPending(null);
      },
      (e: unknown) => {
        setResult({ key, error: toApiError(e) });
        setPending(null);
      },
    );
  };

  const error = current?.error;
  return (
    <Card
      title="Insights"
      dimmed={loading}
      action={
        <div className="flex gap-2">
          {current?.data?.source === 'model' && (
            <Button
              onClick={() => {
                load(true);
              }}
              disabled={loading}
            >
              Regenerate
            </Button>
          )}
          {current?.data === undefined && (
            <Button
              variant="primary"
              onClick={() => {
                load(false);
              }}
              disabled={loading}
            >
              {loading ? 'Generating…' : 'Generate insight'}
            </Button>
          )}
        </div>
      }
    >
      {current === null && !loading && (
        <p className="text-sm text-ink-2">
          A short narrative from Claude about what changed and why it might have, with every claim
          tied to the numbers above. Results are cached for the same data, so repeating a request is
          free.
        </p>
      )}
      {loading && current === null && (
        <p className="text-sm text-ink-2" aria-live="polite">
          Generating… this usually takes under a minute, longer if the answer needs a retry.
        </p>
      )}
      {error?.code === 'LLM_NOT_CONFIGURED' && (
        <Banner tone="info">
          Insights are not configured on this server: set ANTHROPIC_API_KEY to enable them. The
          metrics above do not need it.
        </Banner>
      )}
      {error?.status === 401 && (
        <ApiKeyPrompt
          apiKey={apiKey}
          onApiKey={onApiKey}
          onSubmit={() => {
            load(true);
          }}
          action="regenerate an insight"
        />
      )}
      {error !== undefined && error.code !== 'LLM_NOT_CONFIGURED' && error.status !== 401 && (
        <Banner tone="error">
          {error.message} ({error.code})
        </Banner>
      )}
      {current?.data !== undefined && <InsightView data={current.data} repo={filters.repo} />}
    </Card>
  );
}
