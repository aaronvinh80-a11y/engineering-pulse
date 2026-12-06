import type { InsightData, MetricsData } from '@engineering-pulse/shared';
import type Anthropic from '@anthropic-ai/sdk';
import { applyCaps } from './confidence.js';
import { FACTS_VERSION, type Fact, type FactSheet } from './facts.js';
import { LlmError, type InsightModel } from './llm.js';
import { factSheetMessage, PROMPT_VERSION, retryMessage } from './prompt.js';
import { renderText, toEvidence } from './render.js';
import { type InsightOutput, OUTPUT_SCHEMA_VERSION } from './schema.js';
import { type ValidationCode, type ValidationResult, validateInsight } from './validate.js';

export const CONFIDENCE_NOTE =
  'Confidence is a heuristic rating of evidence strength from deterministic rules, not a probability.';

/** Below this many merged PRs and qualifying reviews, a period is too quiet to compare. */
export const MIN_ACTIVITY = 5;

/**
 * PLAN.md §7.6: no model call when either period has fewer than five merged PRs and fewer than
 * five qualifying reviews. Returns the reason, or null when there is enough activity.
 */
export function insufficientActivity(metrics: MetricsData): string | null {
  const merged = metrics.pullRequests.prsMerged;
  const reviews = metrics.reviews.reviewsSubmitted;
  for (const side of ['current', 'previous'] as const) {
    if (merged[side] < MIN_ACTIVITY && reviews[side] < MIN_ACTIVITY) {
      return `The ${side} period has fewer than ${MIN_ACTIVITY} merged pull requests and fewer than ${MIN_ACTIVITY} reviews, too little activity to compare.`;
    }
  }
  return null;
}

export interface GenerationStats {
  readonly model: string;
  readonly attempts: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly latencyMs: number;
  /** Validation error codes of each failed attempt (never content). */
  readonly failedAttempts: readonly (readonly ValidationCode[])[];
}

export class InvalidOutputError extends LlmError {
  constructor(readonly stats: GenerationStats) {
    super('LLM_OUTPUT_INVALID', 'The model answer failed validation twice');
  }
}

/** JSON parse plus every validation rule; malformed JSON is a schema error like any other. */
function parseAndValidate(text: string, sheet: FactSheet): ValidationResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      ok: false,
      errors: [{ code: 'SCHEMA', path: '', message: 'The answer is not valid JSON.' }],
    };
  }
  return validateInsight(raw, sheet);
}

/**
 * Calls the model, validates the answer, and retries once with the validation errors appended
 * (the assistant turn is passed back unchanged, thinking blocks included). Throws
 * `InvalidOutputError` after a second invalid answer, or `LlmError` for provider failures.
 */
export async function generateInsight(
  model: InsightModel,
  sheet: FactSheet,
  now: () => number = Date.now,
): Promise<{ output: InsightOutput; stats: GenerationStats }> {
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: factSheetMessage(sheet) }];
  const failedAttempts: ValidationCode[][] = [];
  const started = now();
  let attempts = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadInputTokens = 0;
  let servedBy = model.model;

  const attempt = async () => {
    const turn = await model.complete(messages);
    attempts += 1;
    servedBy = turn.model;
    inputTokens += turn.usage.inputTokens;
    outputTokens += turn.usage.outputTokens;
    cacheReadInputTokens += turn.usage.cacheReadInputTokens;
    const result = parseAndValidate(turn.text, sheet);
    if (!result.ok) failedAttempts.push([...new Set(result.errors.map((e) => e.code))]);
    return { turn, result };
  };
  const stats = (): GenerationStats => ({
    model: servedBy,
    attempts,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    latencyMs: now() - started,
    failedAttempts,
  });

  const first = await attempt();
  if (first.result.ok) return { output: first.result.output, stats: stats() };

  messages.push({ role: 'assistant', content: first.turn.content });
  messages.push({ role: 'user', content: retryMessage(first.result.errors) });
  const second = await attempt();
  if (second.result.ok) return { output: second.result.output, stats: stats() };
  throw new InvalidOutputError(stats());
}

/** Deterministic caveats from the data itself, independent of what the model wrote. */
export function dataCaveats(sheet: FactSheet): string[] {
  const caveats: string[] = [];
  if (!sheet.context.coverageComplete || sheet.context.periodPartial) {
    caveats.push(
      'The period is not fully covered by the last successful sync; recent activity may be missing.',
    );
  }
  if (sheet.facts.some((fact) => fact.lowSample === true)) {
    caveats.push('Some statistics rest on fewer than five values and are marked low-sample.');
  }
  caveats.push(
    'GitHub reports current state, not history: draft time counts as waiting time, sizes are final diffs, and reopened items count at their latest close.',
  );
  return caveats;
}

interface RenderVersions {
  readonly model: string | null;
  readonly effort: string | null;
}

const versionsOf = ({ model, effort }: RenderVersions) => ({
  model,
  effort,
  prompt: PROMPT_VERSION,
  outputSchema: OUTPUT_SCHEMA_VERSION,
  facts: FACTS_VERSION,
});

/** Turns validated output into the public response: placeholders rendered, caps applied. */
export function renderInsight(
  output: InsightOutput,
  sheet: FactSheet,
  versions: RenderVersions,
  generatedAt: string,
): InsightData {
  const facts = new Map<string, Fact>(sheet.facts.map((fact) => [fact.id, fact]));
  const evidence = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const fact = facts.get(id);
      return fact === undefined ? [] : [toEvidence(fact)];
    });
  const text = (value: string) => renderText(value, sheet);

  return {
    status: output.status,
    source: 'model',
    insufficientDataReason:
      output.insufficientDataReason === null ? null : text(output.insufficientDataReason),
    summary: output.summary.trim() === '' ? null : text(output.summary),
    observations: output.observations.map((o) => ({
      text: text(o.text),
      direction: o.direction,
      evidence: evidence(o.factIds),
    })),
    hypotheses: output.hypotheses.map((h) => {
      const supporting = h.supportingEvidence.map((e) => e.factId);
      const contradicting = h.contradictingEvidence.map((e) => e.factId);
      return {
        statement: text(h.statement),
        confidence: applyCaps(h.confidenceScore, { supporting, contradicting }, sheet),
        rationale: text(h.rationale),
        supportingEvidence: evidence(supporting),
        contradictingEvidence: evidence(contradicting),
        alternativeExplanations: h.alternativeExplanations.map(text),
        howToVerify: text(h.howToVerify),
      };
    }),
    caveats: output.caveats.map(text),
    dataCaveats: dataCaveats(sheet),
    confidenceNote: CONFIDENCE_NOTE,
    versions: versionsOf(versions),
    generatedAt,
    cached: false,
  };
}

/** The answer when the sufficiency check decides without calling the model. */
export function insufficientInsight(
  reason: string,
  sheet: FactSheet,
  generatedAt: string,
): InsightData {
  return {
    status: 'insufficient_data',
    source: 'sufficiency_check',
    insufficientDataReason: reason,
    summary: null,
    observations: [],
    hypotheses: [],
    caveats: [],
    dataCaveats: dataCaveats(sheet),
    confidenceNote: CONFIDENCE_NOTE,
    versions: versionsOf({ model: null, effort: null }),
    generatedAt,
    cached: false,
  };
}
