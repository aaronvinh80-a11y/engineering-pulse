import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Effort } from '../config.js';
import { SYSTEM_PROMPT } from './prompt.js';
import { InsightOutputSchema } from './schema.js';

export type LlmErrorCode = 'LLM_TIMEOUT' | 'LLM_UNAVAILABLE' | 'LLM_REFUSED' | 'LLM_OUTPUT_INVALID';

/** A model-call failure, mapped to the codes of PLAN.md §7.9. Messages never hold content. */
export class LlmError extends Error {
  override readonly name = 'LlmError';

  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly details: { readonly retryAfterSeconds?: number; readonly status?: number } = {},
  ) {
    super(message);
  }
}

export interface ModelTurn {
  /** The assistant turn exactly as returned, to send back unchanged on a retry. */
  readonly content: Anthropic.ContentBlock[];
  /** The structured-output JSON text. */
  readonly text: string;
  readonly model: string;
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadInputTokens: number;
  };
}

/** The one capability the insight pipeline needs from a model. Tests supply a fake. */
export interface InsightModel {
  readonly model: string;
  readonly effort: Effort;
  complete(messages: Anthropic.MessageParam[]): Promise<ModelTurn>;
}

const TIMEOUT_MS = 60_000;
const MAX_RETRIES = 2;
// Thinking counts towards max_tokens; this leaves room for it and a full answer.
const MAX_TOKENS = 16_000;

function retryAfterSeconds(headers: Headers | undefined): number | undefined {
  const value = Number(headers?.get('retry-after'));
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined;
}

/** Maps SDK errors (after the SDK's own retries) to service error codes. */
export function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new LlmError('LLM_TIMEOUT', 'The model did not respond in time');
  }
  if (error instanceof Anthropic.RateLimitError) {
    const retry = retryAfterSeconds(error.headers);
    return new LlmError('LLM_UNAVAILABLE', 'The model provider is rate limiting requests', {
      status: 429,
      ...(retry === undefined ? {} : { retryAfterSeconds: retry }),
    });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new LlmError('LLM_UNAVAILABLE', 'Could not reach the model provider');
  }
  if (error instanceof Anthropic.APIError) {
    // 401/403 (key), 404 (model id), 400 (request), 5xx and 529 (overloaded).
    return new LlmError(
      'LLM_UNAVAILABLE',
      `The model provider rejected the request (status ${String(error.status)})`,
      {
        ...(typeof error.status === 'number' ? { status: error.status } : {}),
      },
    );
  }
  return new LlmError('LLM_UNAVAILABLE', 'Unexpected error calling the model provider');
}

/**
 * Claude via the Messages API with structured output. Adaptive thinking is the model's
 * default and is left on; effort is set explicitly. No temperature (rejected by the model) and
 * no automatic fallback to another model: a refusal is reported, not rerouted.
 */
export class AnthropicInsightModel implements InsightModel {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    readonly model: string,
    readonly effort: Effort,
    /** Tests pass a fake `fetch` and `maxRetries: 0`. */
    transport: { readonly fetch?: typeof fetch; readonly maxRetries?: number } = {},
  ) {
    this.client = new Anthropic({
      apiKey,
      timeout: TIMEOUT_MS,
      maxRetries: transport.maxRetries ?? MAX_RETRIES,
      ...(transport.fetch === undefined ? {} : { fetch: transport.fetch }),
    });
  }

  async complete(messages: Anthropic.MessageParam[]): Promise<ModelTurn> {
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create({
        model: this.model,
        max_tokens: MAX_TOKENS,
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        messages,
        output_config: { effort: this.effort, format: zodOutputFormat(InsightOutputSchema) },
      });
    } catch (error) {
      throw toLlmError(error);
    }
    if (response.stop_reason === 'refusal') {
      const category = response.stop_details?.category ?? 'unspecified';
      throw new LlmError('LLM_REFUSED', `The model declined to answer (category: ${category})`);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new LlmError('LLM_OUTPUT_INVALID', 'The model answer was cut off at the token limit');
    }
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');
    return {
      content: response.content,
      text,
      model: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
      },
    };
  }
}
