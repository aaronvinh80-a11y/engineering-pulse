import { describe, expect, it } from 'vitest';
import { CASES, caseInputs } from '../eval/cases.js';
import {
  generateInsight,
  insufficientActivity,
  InvalidOutputError,
  renderInsight,
} from '../src/insights/generate.js';
import { AnthropicInsightModel, LlmError } from '../src/insights/llm.js';
import { SYSTEM_PROMPT } from '../src/insights/prompt.js';
import { FakeModel, validOutput } from './fixtures/insights.js';
import { TEST_SECRETS } from './helpers.js';

// Mocked: the generation loop with a scripted model, and the Anthropic client against a fake
// fetch. No real API is called.

const caseNamed = (id: string) => {
  const found = CASES.find((c) => c.id === id);
  if (found === undefined) throw new Error(`missing case ${id}`);
  return caseInputs(found.dataset);
};
const { sheet, metrics } = caseNamed('review-bottleneck');
const clock = () => {
  let t = 0;
  return () => (t += 250);
};

describe('generateInsight (mocked)', () => {
  it('returns a valid first answer after one call', async () => {
    const model = new FakeModel([validOutput(sheet)]);
    const { output, stats } = await generateInsight(model, sheet, clock());
    expect(output.status).toBe('ok');
    expect(stats).toMatchObject({ attempts: 1, failedAttempts: [], inputTokens: 1000 });
    expect(model.calls).toHaveLength(1);
  });

  it('retries once with the errors and the assistant turn passed back unchanged', async () => {
    const bad = { ...validOutput(sheet), summary: 'Waits rose 7x.' };
    const model = new FakeModel([bad, validOutput(sheet)]);
    const { stats } = await generateInsight(model, sheet, clock());

    expect(stats).toMatchObject({ attempts: 2, failedAttempts: [['DIGITS_IN_PROSE']] });
    expect(stats.inputTokens).toBe(2000);
    const second = model.calls[1] ?? [];
    expect(second).toHaveLength(3);
    // Thinking block included: the turn goes back exactly as the API returned it.
    expect(second[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'scratch work', signature: 'sig-1' },
        { type: 'text', text: JSON.stringify(bad), citations: null },
      ],
    });
    expect(second[2]?.role).toBe('user');
    const retry = second[2]?.content;
    expect(typeof retry === 'string' ? retry : '').toContain('summary: Prose contains digits');
  });

  it('fails with InvalidOutputError after a second invalid answer', async () => {
    const model = new FakeModel([
      'not json',
      JSON.stringify({ ...validOutput(sheet), hypotheses: 'x' }),
    ]);
    const error = await generateInsight(model, sheet, clock()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidOutputError);
    expect(error).toMatchObject({
      code: 'LLM_OUTPUT_INVALID',
      stats: { attempts: 2, failedAttempts: [['SCHEMA'], ['SCHEMA']] },
    });
  });

  it('passes provider failures through without retrying', async () => {
    const model = new FakeModel([new LlmError('LLM_TIMEOUT', 'slow')]);
    await expect(generateInsight(model, sheet)).rejects.toMatchObject({ code: 'LLM_TIMEOUT' });
    expect(model.calls).toHaveLength(1);
  });
});

describe('renderInsight (mocked)', () => {
  it('renders placeholders, attaches evidence and applies caps', () => {
    const data = renderInsight(
      validOutput(sheet),
      sheet,
      { model: 'claude-sonnet-5-5', effort: 'medium' },
      '2026-12-06T12:00:00.000Z',
    );
    expect(data.summary).toBe(
      'The median wait for a first review rose to 28.8 h from 4.0 h, while fewer people reviewed.',
    );
    expect(data.observations[1]?.text).toBe(
      'Active reviewers fell to 2; #330 is the longest wait.',
    );
    expect(data.observations[0]?.evidence[0]).toMatchObject({
      factId: 'pr.timeToFirstReviewHours.p50.deltaPct',
      display: '+620.0%',
    });
    expect(data.hypotheses[0]?.confidence).toEqual({
      level: 'high',
      score: 0.8,
      capped: false,
      capReasons: [],
    });
    expect(data).toMatchObject({ source: 'model', cached: false });
    expect(data.versions).toMatchObject({ prompt: '1', outputSchema: '1', facts: '1' });
    expect(data.dataCaveats.at(-1)).toContain('GitHub reports current state');
  });
});

describe('insufficientActivity (mocked)', () => {
  it('stops quiet periods before the model', () => {
    expect(insufficientActivity(caseNamed('too-quiet').metrics)).toContain('fewer than 5');
  });

  it('lets periods with enough merged PRs or reviews through', () => {
    expect(insufficientActivity(metrics)).toBeNull();
    // Six merged PRs but only two reviews: one of the two signals is enough.
    expect(insufficientActivity(caseNamed('sparse-signals').metrics)).toBeNull();
  });
});

// ---- The Anthropic client against a fake fetch --------------------------------------------

interface Captured {
  body: Record<string, unknown>;
  headers: Headers;
}

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const requests: Captured[] = [];
  const fetch = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requests.push({
      body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >,
      headers: new Headers(init?.headers),
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
      }),
    );
  };
  return { fetch, requests };
}

const message = (overrides: Record<string, unknown> = {}) => ({
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model: 'claude-sonnet-5-5',
  content: [
    { type: 'thinking', thinking: 'notes', signature: 'sig' },
    { type: 'text', text: '{"status":"ok"}' },
  ],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: {
    input_tokens: 1200,
    output_tokens: 300,
    cache_read_input_tokens: 900,
    cache_creation_input_tokens: 0,
  },
  ...overrides,
});

const modelWith = (fetch: typeof globalThis.fetch) =>
  new AnthropicInsightModel(TEST_SECRETS.anthropicApiKey, 'claude-sonnet-5-5', 'medium', {
    fetch,
    maxRetries: 0,
  });

describe('AnthropicInsightModel (mocked)', () => {
  it('sends the model, effort, structured output and cached system prompt; no temperature', async () => {
    const { fetch, requests } = fakeFetch(200, message());
    const turn = await modelWith(fetch).complete([{ role: 'user', content: 'facts' }]);

    const body = requests[0]?.body ?? {};
    expect(body).toMatchObject({
      model: 'claude-sonnet-5-5',
      max_tokens: 16_000,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('thinking');
    expect(turn).toMatchObject({
      text: '{"status":"ok"}',
      usage: { inputTokens: 1200, outputTokens: 300, cacheReadInputTokens: 900 },
    });
    expect(turn.content).toHaveLength(2);
  });

  it('reports a refusal as LLM_REFUSED with its category, without falling back', async () => {
    const { fetch, requests } = fakeFetch(
      200,
      message({ stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }),
    );
    await expect(modelWith(fetch).complete([])).rejects.toMatchObject({
      code: 'LLM_REFUSED',
      message: expect.stringContaining('cyber') as unknown,
    });
    expect(requests).toHaveLength(1);
  });

  it('treats a max_tokens stop as invalid output', async () => {
    const { fetch } = fakeFetch(200, message({ stop_reason: 'max_tokens' }));
    await expect(modelWith(fetch).complete([])).rejects.toMatchObject({
      code: 'LLM_OUTPUT_INVALID',
    });
  });

  it('maps a 429 to LLM_UNAVAILABLE with the Retry-After seconds', async () => {
    const { fetch } = fakeFetch(
      429,
      { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } },
      { 'retry-after': '17' },
    );
    await expect(modelWith(fetch).complete([])).rejects.toMatchObject({
      code: 'LLM_UNAVAILABLE',
      details: { status: 429, retryAfterSeconds: 17 },
    });
  });

  it('maps an authentication failure to LLM_UNAVAILABLE without echoing the key', async () => {
    const { fetch } = fakeFetch(401, {
      type: 'error',
      error: { type: 'authentication_error', message: 'invalid x-api-key' },
    });
    const error = await modelWith(fetch)
      .complete([])
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'LLM_UNAVAILABLE', details: { status: 401 } });
    expect((error as Error).message).not.toContain(TEST_SECRETS.anthropicApiKey);
  });
});
