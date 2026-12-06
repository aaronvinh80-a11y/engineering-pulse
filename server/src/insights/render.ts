import type { InsightEvidence } from '@engineering-pulse/shared';
import { type Fact, type FactSheet, precisionOf } from './facts.js';
import { PLACEHOLDER } from './validate.js';

const signed = (text: string, value: number) => (value > 0 ? `+${text}` : text);

/** Formats a fact for display; changes carry a sign. */
export function formatFact(fact: Fact): string {
  const digits = precisionOf(fact.unit);
  const abs = fact.value.toFixed(digits);
  const isChange = fact.id.endsWith('.delta') || fact.id.endsWith('.deltaPct');
  const text = {
    count: abs,
    hours: `${abs} h`,
    percent: `${abs}%`,
    percentagePoints: `${abs} pp`,
    lines: `${abs} lines`,
  }[fact.unit];
  return isChange ? signed(text, fact.value) : text;
}

export function toEvidence(fact: Fact): InsightEvidence {
  return {
    factId: fact.id,
    label: fact.label,
    value: fact.value,
    unit: fact.unit,
    display: formatFact(fact),
    n: fact.n ?? null,
    lowSample: fact.lowSample ?? false,
  };
}

/**
 * Replaces placeholders with the sheet's authoritative values. Call only on validated output:
 * every placeholder then refers to a known fact or PR.
 */
export function renderText(text: string, sheet: FactSheet): string {
  const facts = new Map(sheet.facts.map((fact) => [fact.id, fact]));
  return text.replace(PLACEHOLDER, (whole, kind: string, ref: string) => {
    if (kind === 'pr') return `#${ref}`;
    const fact = facts.get(ref);
    return fact === undefined ? whole : formatFact(fact);
  });
}
