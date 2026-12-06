import { type InsightData, InsightDataSchema } from '@engineering-pulse/shared';
import type { Database, Statement } from 'better-sqlite3';
import type { IsoTimestamp } from '../time.js';

export interface CachedInsight {
  readonly cacheKey: string;
  readonly repoId: number;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly schemaVersion: string;
  readonly factsVersion: string;
  readonly data: InsightData;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly createdAt: IsoTimestamp;
}

/** Validated, rendered insights keyed by the hash of their inputs (PLAN.md §7.8). */
export class InsightStore {
  private readonly getStmt: Statement<[string], { responseJson: string }>;
  private readonly putStmt: Statement;

  constructor(db: Database) {
    this.getStmt = db.prepare(
      'SELECT response_json AS responseJson FROM insights WHERE cache_key = ?',
    );
    this.putStmt = db.prepare(`
      INSERT INTO insights (cache_key, repo_id, period_from, period_to, model, prompt_version,
                            schema_version, facts_version, response_json, input_tokens,
                            output_tokens, latency_ms, created_at)
      VALUES (@cacheKey, @repoId, @periodFrom, @periodTo, @model, @promptVersion, @schemaVersion,
              @factsVersion, @responseJson, @inputTokens, @outputTokens, @latencyMs, @createdAt)
      ON CONFLICT (cache_key) DO UPDATE SET
        response_json = excluded.response_json, input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens, latency_ms = excluded.latency_ms,
        created_at = excluded.created_at`);
  }

  /** The cached insight, or undefined. A row that no longer matches the schema is ignored. */
  get(cacheKey: string): InsightData | undefined {
    const row = this.getStmt.get(cacheKey);
    if (row === undefined) return undefined;
    const parsed = InsightDataSchema.safeParse(JSON.parse(row.responseJson));
    return parsed.success ? parsed.data : undefined;
  }

  /** Stores (or, on refresh, replaces) an insight. Only validated output reaches this point. */
  put({ data, ...row }: CachedInsight): void {
    this.putStmt.run({ ...row, responseJson: JSON.stringify(data) });
  }
}
