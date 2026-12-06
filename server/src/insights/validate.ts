import { round } from '../metrics/stats.js';
import { type Fact, type FactSheet, precisionOf } from './facts.js';
import { type InsightOutput, InsightOutputSchema } from './schema.js';

export type ValidationCode =
  | 'SCHEMA'
  | 'MISSING_REASON'
  | 'EMPTY_SUMMARY'
  | 'BAD_PLACEHOLDER'
  | 'UNKNOWN_FACT'
  | 'UNKNOWN_PR'
  | 'DIGITS_IN_PROSE'
  | 'MISSING_FACTS'
  | 'CLAIMED_VALUE_MISMATCH'
  | 'DIRECTION_MISMATCH'
  | 'MISSING_SUPPORT'
  | 'MISSING_ALTERNATIVE'
  | 'SCORE_OUT_OF_RANGE';

export interface ValidationError {
  readonly code: ValidationCode;
  /** Where in the output, e.g. `hypotheses.0.supportingEvidence.1`. */
  readonly path: string;
  /** Sent back to the model on the retry; names fact ids, never secrets. */
  readonly message: string;
}

export type ValidationResult =
  | { readonly ok: true; readonly output: InsightOutput }
  | { readonly ok: false; readonly errors: readonly ValidationError[] };

/** `{{fact:<id>}}` and `{{pr:<number>}}`, the only way numbers may enter prose. */
export const PLACEHOLDER = /\{\{(fact|pr):([^{}]+)\}\}/g;

/** Change below this many percent counts as flat (PLAN.md §7.5). */
export const FLAT_THRESHOLD_PCT = 5;

const COMPARISON_SUFFIXES = new Set(['current', 'previous', 'delta', 'deltaPct']);

export type Direction = 'increased' | 'decreased' | 'flat';

/** The direction of the metric a fact belongs to, from the sheet's own values. */
export function directionOf(factId: string, facts: ReadonlyMap<string, Fact>): Direction | null {
  const dot = factId.lastIndexOf('.');
  if (dot < 0 || !COMPARISON_SUFFIXES.has(factId.slice(dot + 1))) return null;
  const base = factId.slice(0, dot);
  const pct = facts.get(`${base}.deltaPct`)?.value;
  const delta = facts.get(`${base}.delta`)?.value;
  const current = facts.get(`${base}.current`)?.value;
  const previous = facts.get(`${base}.previous`)?.value;
  const sign = (x: number): Direction => (x > 0 ? 'increased' : x < 0 ? 'decreased' : 'flat');
  if (pct !== undefined) return Math.abs(pct) < FLAT_THRESHOLD_PCT ? 'flat' : sign(pct);
  if (current !== undefined && previous !== undefined) {
    if (previous > 0) {
      const change = ((current - previous) / previous) * 100;
      return Math.abs(change) < FLAT_THRESHOLD_PCT ? 'flat' : sign(change);
    }
    return sign(current - previous);
  }
  return delta === undefined ? null : sign(delta);
}

/** Text fields of the output with their paths, for placeholder and digit checks. */
function proseFields(output: InsightOutput): [string, string][] {
  const fields: [string, string][] = [['summary', output.summary]];
  if (output.insufficientDataReason !== null) {
    fields.push(['insufficientDataReason', output.insufficientDataReason]);
  }
  output.observations.forEach((o, i) => fields.push([`observations.${i}.text`, o.text]));
  output.hypotheses.forEach((h, i) => {
    fields.push([`hypotheses.${i}.statement`, h.statement]);
    fields.push([`hypotheses.${i}.rationale`, h.rationale]);
    fields.push([`hypotheses.${i}.howToVerify`, h.howToVerify]);
    h.alternativeExplanations.forEach((a, j) =>
      fields.push([`hypotheses.${i}.alternativeExplanations.${j}`, a]),
    );
  });
  output.caveats.forEach((c, i) => fields.push([`caveats.${i}`, c]));
  return fields;
}

/** Runs every check of PLAN.md §7.5 and returns all errors, not just the first. */
export function validateInsight(raw: unknown, sheet: FactSheet): ValidationResult {
  const parsed = InsightOutputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        code: 'SCHEMA',
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }
  const output = parsed.data;
  const facts = new Map(sheet.facts.map((fact) => [fact.id, fact]));
  const prs = new Set(sheet.pullRequests);
  const errors: ValidationError[] = [];
  const fail = (code: ValidationCode, path: string, message: string) =>
    errors.push({ code, path, message });

  if (output.status === 'insufficient_data' && !output.insufficientDataReason?.trim()) {
    fail('MISSING_REASON', 'insufficientDataReason', 'Give a reason for insufficient_data.');
  }
  if (output.status === 'ok' && output.summary.trim() === '') {
    fail('EMPTY_SUMMARY', 'summary', 'The summary is empty.');
  }

  for (const [path, text] of proseFields(output)) {
    for (const match of text.matchAll(PLACEHOLDER)) {
      const [whole, kind, ref] = match as unknown as [string, 'fact' | 'pr', string];
      if (kind === 'fact' && !facts.has(ref)) {
        fail('UNKNOWN_FACT', path, `${whole} is not a fact in the sheet.`);
      }
      if (kind === 'pr' && !(/^\d+$/.test(ref) && prs.has(Number(ref)))) {
        fail('UNKNOWN_PR', path, `${whole} is not a pull request listed in the sheet.`);
      }
    }
    const rest = text.replace(PLACEHOLDER, '');
    if (rest.includes('{{') || rest.includes('}}')) {
      fail('BAD_PLACEHOLDER', path, 'Malformed placeholder; use {{fact:<id>}} or {{pr:<number>}}.');
    }
    if (/\p{Nd}/u.test(rest)) {
      fail('DIGITS_IN_PROSE', path, 'Prose contains digits; write numbers only as {{fact:<id>}}.');
    }
  }

  output.observations.forEach((observation, i) => {
    const path = `observations.${i}`;
    if (observation.factIds.length === 0) {
      fail('MISSING_FACTS', path, 'Each observation must cite at least one fact id.');
    }
    for (const id of observation.factIds) {
      if (!facts.has(id))
        fail('UNKNOWN_FACT', `${path}.factIds`, `${id} is not a fact in the sheet.`);
    }
    const primary = observation.factIds[0];
    if (primary === undefined || !facts.has(primary)) return;
    const expected = directionOf(primary, facts);
    if (expected === null && observation.direction !== 'not_applicable') {
      fail(
        'DIRECTION_MISMATCH',
        `${path}.direction`,
        `${primary} has no period comparison; use not_applicable.`,
      );
    } else if (expected !== null && observation.direction !== expected) {
      fail(
        'DIRECTION_MISMATCH',
        `${path}.direction`,
        `${primary} ${expected === 'flat' ? 'is flat (change under five percent)' : expected}, not ${observation.direction}.`,
      );
    }
  });

  output.hypotheses.forEach((hypothesis, i) => {
    const path = `hypotheses.${i}`;
    if (hypothesis.supportingEvidence.length === 0) {
      fail('MISSING_SUPPORT', path, 'Each hypothesis needs at least one supporting fact.');
    }
    if (hypothesis.alternativeExplanations.filter((a) => a.trim() !== '').length === 0) {
      fail(
        'MISSING_ALTERNATIVE',
        path,
        'Each hypothesis needs at least one alternative explanation.',
      );
    }
    if (!(hypothesis.confidenceScore >= 0 && hypothesis.confidenceScore <= 1)) {
      fail(
        'SCORE_OUT_OF_RANGE',
        `${path}.confidenceScore`,
        'confidenceScore must be between 0 and 1.',
      );
    }
    const evidence = [
      ...hypothesis.supportingEvidence.map(
        (e, j) => [e, `${path}.supportingEvidence.${j}`] as const,
      ),
      ...hypothesis.contradictingEvidence.map(
        (e, j) => [e, `${path}.contradictingEvidence.${j}`] as const,
      ),
    ];
    for (const [item, itemPath] of evidence) {
      const fact = facts.get(item.factId);
      if (fact === undefined) {
        fail('UNKNOWN_FACT', itemPath, `${item.factId} is not a fact in the sheet.`);
      } else if (round(item.claimedValue, precisionOf(fact.unit)) !== fact.value) {
        fail(
          'CLAIMED_VALUE_MISMATCH',
          itemPath,
          `claimedValue for ${item.factId} must equal the sheet value exactly.`,
        );
      }
    }
  });

  return errors.length === 0 ? { ok: true, output } : { ok: false, errors };
}
