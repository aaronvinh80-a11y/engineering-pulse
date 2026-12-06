/**
 * npm run eval:llm [-- --case <id>]
 *
 * Live model: runs every synthetic case (eval/cases.ts) through the same pipeline as the
 * /insights endpoint (sufficiency check, model, validation with one retry, caps, rendering),
 * scores it (eval/score.ts) and writes the full results to eval/results/ (git-ignored: it holds
 * model output). Costs one or two model calls per case. Exit code 1 if any case errored.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AnthropicEnvSchema } from '../src/config.js';
import {
  generateInsight,
  insufficientActivity,
  insufficientInsight,
  InvalidOutputError,
  renderInsight,
} from '../src/insights/generate.js';
import { FACTS_VERSION } from '../src/insights/facts.js';
import { AnthropicInsightModel, LlmError } from '../src/insights/llm.js';
import { PROMPT_VERSION } from '../src/insights/prompt.js';
import { OUTPUT_SCHEMA_VERSION } from '../src/insights/schema.js';
import { toIsoTimestamp } from '../src/time.js';
import { CASES, caseInputs, type EvalCase } from './cases.js';
import { type CaseRun, type CaseScore, scoreCase } from './score.js';

async function runCase(evalCase: EvalCase, model: AnthropicInsightModel): Promise<CaseRun> {
  const { sheet, metrics } = caseInputs(evalCase.dataset);
  const generatedAt = toIsoTimestamp(new Date());
  const reason = insufficientActivity(metrics);
  if (reason !== null) {
    return { kind: 'server', data: insufficientInsight(reason, sheet, generatedAt) };
  }
  try {
    const { output, stats } = await generateInsight(model, sheet);
    const data = renderInsight(
      output,
      sheet,
      { model: stats.model, effort: model.effort },
      generatedAt,
    );
    return { kind: 'model', output, data, stats };
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    return {
      kind: 'error',
      code: error.code,
      stats: error instanceof InvalidOutputError ? error.stats : undefined,
    };
  }
}

const yes = (value: boolean | null) => (value === null ? '-' : value ? 'yes' : 'NO');

function table(scores: readonly CaseScore[]): string {
  const header = [
    'case',
    'outcome',
    'valid',
    'tries',
    'status ok',
    'obs',
    'hyp',
    'cites',
    'claims',
    'key fact',
    'max conf',
    'conf ok',
    'causal',
    'in tok',
    'out tok',
    'ms',
  ];
  const rows = scores.map((s) => [
    s.id,
    s.errorCode ?? s.outcome,
    yes(s.valid),
    String(s.attempts),
    yes(s.statusAsExpected),
    String(s.observations),
    String(s.hypotheses),
    String(s.citations),
    String(s.numericClaims),
    yes(s.expectedFactsCited),
    s.highestConfidence ?? '-',
    yes(s.confidenceWithinExpected),
    String(s.causalPhrases),
    String(s.inputTokens),
    String(s.outputTokens),
    String(s.latencyMs),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]) =>
    cells.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ');
  return [line(header), ...rows.map(line)].join('\n');
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { case: { type: 'string' } } });
  const cases = values.case === undefined ? CASES : CASES.filter((c) => c.id === values.case);
  if (cases.length === 0) {
    console.error(`Unknown case. Known: ${CASES.map((c) => c.id).join(', ')}`);
    return 2;
  }
  const env = AnthropicEnvSchema.parse(process.env);
  if (env.ANTHROPIC_API_KEY === undefined) {
    console.error('ANTHROPIC_API_KEY is not set; the live eval needs it.');
    return 2;
  }
  const model = new AnthropicInsightModel(
    env.ANTHROPIC_API_KEY,
    env.ANTHROPIC_MODEL,
    env.ANTHROPIC_EFFORT,
  );

  const startedAt = toIsoTimestamp(new Date());
  const results: { case: EvalCase['id']; score: CaseScore; run: CaseRun }[] = [];
  for (const evalCase of cases) {
    const run = await runCase(evalCase, model);
    results.push({ case: evalCase.id, score: scoreCase(evalCase, run), run });
  }
  const scores = results.map((r) => r.score);

  const report = {
    label: 'live model',
    startedAt,
    model: model.model,
    effort: model.effort,
    versions: { prompt: PROMPT_VERSION, outputSchema: OUTPUT_SCHEMA_VERSION, facts: FACTS_VERSION },
    totals: {
      cases: scores.length,
      modelCalls: scores.reduce((sum, s) => sum + s.attempts, 0),
      inputTokens: scores.reduce((sum, s) => sum + s.inputTokens, 0),
      outputTokens: scores.reduce((sum, s) => sum + s.outputTokens, 0),
    },
    results,
  };
  const dir = join(dirname(fileURLToPath(import.meta.url)), 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${startedAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);

  process.stdout.write(
    `Live model eval: ${model.model}, effort ${model.effort}, prompt v${PROMPT_VERSION}, ` +
      `schema v${OUTPUT_SCHEMA_VERSION}, facts v${FACTS_VERSION}\n\n${table(scores)}\n\n` +
      `Model calls ${report.totals.modelCalls}; tokens in ${report.totals.inputTokens}, ` +
      `out ${report.totals.outputTokens}. Full results: ${file}\n`,
  );
  return scores.some((s) => s.outcome === 'error') ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  },
);
