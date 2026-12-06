import type Anthropic from '@anthropic-ai/sdk';
import type { Effort } from '../../src/config.js';
import type { FactSheet } from '../../src/insights/facts.js';
import type { InsightModel, ModelTurn } from '../../src/insights/llm.js';
import type { InsightOutput } from '../../src/insights/schema.js';

/** The value of a fact in the sheet; throws if the fixture refers to a fact that is absent. */
export function valueOf(sheet: FactSheet, id: string): number {
  const fact = sheet.facts.find((f) => f.id === id);
  if (fact === undefined) throw new Error(`fixture refers to missing fact ${id}`);
  return fact.value;
}

/** A correct answer for the `review-bottleneck` case: passes every validation rule. */
export function validOutput(sheet: FactSheet): InsightOutput {
  return {
    status: 'ok',
    insufficientDataReason: null,
    summary:
      'The median wait for a first review rose to {{fact:pr.timeToFirstReviewHours.p50.current}} from {{fact:pr.timeToFirstReviewHours.p50.previous}}, while fewer people reviewed.',
    observations: [
      {
        text: 'The median time to first review changed by {{fact:pr.timeToFirstReviewHours.p50.deltaPct}}.',
        direction: 'increased',
        factIds: [
          'pr.timeToFirstReviewHours.p50.deltaPct',
          'pr.timeToFirstReviewHours.p50.current',
        ],
      },
      {
        text: 'Active reviewers fell to {{fact:reviews.activeReviewers.current}}; {{pr:330}} is the longest wait.',
        direction: 'decreased',
        factIds: ['reviews.activeReviewers.current'],
      },
    ],
    hypotheses: [
      {
        statement: 'Review capacity may have become a bottleneck.',
        supportingEvidence: [
          {
            factId: 'pr.timeToFirstReviewHours.p50.current',
            claimedValue: valueOf(sheet, 'pr.timeToFirstReviewHours.p50.current'),
          },
          {
            factId: 'reviews.activeReviewers.current',
            claimedValue: valueOf(sheet, 'reviews.activeReviewers.current'),
          },
        ],
        contradictingEvidence: [],
        alternativeExplanations: ['Reviewers may have been away for part of the period.'],
        confidenceScore: 0.8,
        rationale: 'Waits grew while the pool of reviewers shrank.',
        howToVerify: 'Compare reviewer availability with the review queue for the period.',
      },
    ],
    caveats: [],
  };
}

export type Answer = string | InsightOutput | Error;

/**
 * A scripted model. Each `complete` call takes the next answer: an object is sent as its JSON
 * text, a string as-is, an Error is thrown. Records the messages of each call.
 */
export class FakeModel implements InsightModel {
  readonly model = 'claude-sonnet-5-5';
  readonly effort: Effort = 'medium';
  readonly calls: Anthropic.MessageParam[][] = [];

  constructor(private readonly answers: Answer[]) {}

  complete(messages: Anthropic.MessageParam[]): Promise<ModelTurn> {
    this.calls.push(structuredClone(messages));
    const next = this.answers.shift();
    if (next === undefined) return Promise.reject(new Error('FakeModel: no answer left'));
    if (next instanceof Error) return Promise.reject(next);
    const text = typeof next === 'string' ? next : JSON.stringify(next);
    return Promise.resolve({
      content: [
        { type: 'thinking', thinking: 'scratch work', signature: 'sig-1' },
        { type: 'text', text, citations: null },
      ],
      text,
      model: this.model,
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadInputTokens: 0 },
    });
  }
}
