import type { Database, Statement } from 'better-sqlite3';
import type { IsoTimestamp } from '../time.js';

export type SyncMode = 'backfill' | 'incremental';
export type SyncStatus = 'running' | 'succeeded' | 'failed';

export interface SyncRun {
  readonly id: string;
  readonly repoFullName: string;
  readonly mode: SyncMode;
  readonly status: SyncStatus;
  readonly historyFloor: IsoTimestamp;
  readonly startedAt: IsoTimestamp;
  readonly finishedAt: IsoTimestamp | null;
  readonly stage: string | null;
  readonly stats: Readonly<Record<string, number>> | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

interface SyncRunRow extends Omit<SyncRun, 'stats'> {
  readonly statsJson: string | null;
}

export interface NewSyncRun {
  readonly id: string;
  readonly repoFullName: string;
  readonly mode: SyncMode;
  readonly historyFloor: IsoTimestamp;
  readonly startedAt: IsoTimestamp;
}

const SELECT_RUN = `
  SELECT id, repo_full_name AS repoFullName, mode, status, history_floor AS historyFloor,
         started_at AS startedAt, finished_at AS finishedAt, stage, stats_json AS statsJson,
         error_code AS errorCode, error_message AS errorMessage
  FROM sync_runs`;

function toSyncRun({ statsJson, ...row }: SyncRunRow): SyncRun {
  return { ...row, stats: statsJson === null ? null : (JSON.parse(statsJson) as SyncRun['stats']) };
}

/**
 * Sync job records and the coverage checkpoints they control.
 * Coverage (`history_start`, `complete_through`) changes only in `succeed`, in the same
 * transaction that marks the run succeeded, and it never shrinks.
 */
export class SyncRunStore {
  private readonly insertStmt: Statement;
  private readonly getStmt: Statement;
  private readonly findRunningStmt: Statement;
  private readonly latestStmt: Statement;
  private readonly setStageStmt: Statement;
  private readonly failStmt: Statement;
  private readonly succeedStmt: Statement;
  private readonly advanceCoverageStmt: Statement;
  private readonly interruptStmt: Statement;

  constructor(private readonly db: Database) {
    this.insertStmt = db.prepare(`
      INSERT INTO sync_runs (id, repo_full_name, mode, status, history_floor, started_at)
      VALUES (@id, @repoFullName, @mode, 'running', @historyFloor, @startedAt)`);
    this.getStmt = db.prepare(`${SELECT_RUN} WHERE id = ?`);
    this.findRunningStmt = db.prepare(
      `${SELECT_RUN} WHERE repo_full_name = ? AND status = 'running'`,
    );
    this.latestStmt = db.prepare(
      `${SELECT_RUN} WHERE repo_full_name = ? ORDER BY started_at DESC LIMIT 1`,
    );
    this.setStageStmt = db.prepare(
      `UPDATE sync_runs SET stage = ?, stats_json = ? WHERE id = ? AND status = 'running'`,
    );
    this.failStmt = db.prepare(`
      UPDATE sync_runs
      SET status = 'failed', finished_at = ?, error_code = ?, error_message = ?, stats_json = ?
      WHERE id = ? AND status = 'running'`);
    this.succeedStmt = db.prepare(`
      UPDATE sync_runs SET status = 'succeeded', finished_at = ?, stage = NULL, stats_json = ?
      WHERE id = ? AND status = 'running'`);
    // MIN/MAX keep coverage monotonic: a later, narrower sync can never shrink it.
    this.advanceCoverageStmt = db.prepare(`
      UPDATE repositories SET
        history_start = CASE WHEN history_start IS NULL OR @historyFloor < history_start
                             THEN @historyFloor ELSE history_start END,
        complete_through = CASE WHEN complete_through IS NULL OR @startedAt > complete_through
                                THEN @startedAt ELSE complete_through END,
        last_sync_id = @runId
      WHERE full_name = @repoFullName`);
    this.interruptStmt = db.prepare(`
      UPDATE sync_runs
      SET status = 'failed', finished_at = ?, error_code = 'INTERRUPTED',
          error_message = 'The server stopped before this sync finished'
      WHERE status = 'running'`);
  }

  start(run: NewSyncRun): SyncRun {
    this.insertStmt.run(run);
    const stored = this.get(run.id);
    if (stored === undefined) throw new Error(`Sync run ${run.id} was not stored`);
    return stored;
  }

  get(id: string): SyncRun | undefined {
    const row = this.getStmt.get(id) as SyncRunRow | undefined;
    return row === undefined ? undefined : toSyncRun(row);
  }

  findRunning(repoFullName: string): SyncRun | undefined {
    const row = this.findRunningStmt.get(repoFullName) as SyncRunRow | undefined;
    return row === undefined ? undefined : toSyncRun(row);
  }

  /** The most recently started run for a repository, whatever its status. */
  latest(repoFullName: string): SyncRun | undefined {
    const row = this.latestStmt.get(repoFullName) as SyncRunRow | undefined;
    return row === undefined ? undefined : toSyncRun(row);
  }

  setStage(id: string, stage: string, stats: Readonly<Record<string, number>>): void {
    this.setStageStmt.run(stage, JSON.stringify(stats), id);
  }

  /** Marks a run failed. Coverage is untouched, so the next run repeats the work. */
  fail(
    id: string,
    failure: {
      readonly at: IsoTimestamp;
      readonly code: string;
      readonly message: string;
      readonly stats: Readonly<Record<string, number>>;
    },
  ): void {
    this.failStmt.run(failure.at, failure.code, failure.message, JSON.stringify(failure.stats), id);
  }

  /**
   * Marks a run succeeded and advances the repository's coverage in one transaction.
   * Call only after every stage's data has been persisted.
   */
  succeed(id: string, at: IsoTimestamp, stats: Readonly<Record<string, number>>): void {
    this.db.transaction(() => {
      const run = this.get(id);
      if (run?.status !== 'running') {
        throw new Error(`Sync run ${id} is not running`);
      }
      this.succeedStmt.run(at, JSON.stringify(stats), id);
      const updated = this.advanceCoverageStmt.run({
        historyFloor: run.historyFloor,
        startedAt: run.startedAt,
        runId: id,
        repoFullName: run.repoFullName,
      });
      if (updated.changes !== 1) {
        throw new Error(`Repository ${run.repoFullName} is not stored`);
      }
    })();
  }

  /** On startup: runs left `running` by a previous process can never finish. */
  failInterruptedRuns(at: IsoTimestamp): number {
    return this.interruptStmt.run(at).changes;
  }
}
