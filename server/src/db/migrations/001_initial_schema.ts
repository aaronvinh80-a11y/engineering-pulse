// Initial schema. Never edit a released migration; add a new one instead.
// The GLOB check enforces the canonical timestamp format (see src/time.ts).

const TS =
  "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'";

export const sql = `
CREATE TABLE repositories (
  id               INTEGER PRIMARY KEY,
  owner            TEXT NOT NULL,
  name             TEXT NOT NULL,
  full_name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  default_branch   TEXT NOT NULL,
  history_start    TEXT CHECK (history_start ${TS}),
  complete_through TEXT CHECK (complete_through ${TS}),
  last_sync_id     TEXT
);

CREATE TABLE pull_requests (
  id                 INTEGER PRIMARY KEY,
  repo_id            INTEGER NOT NULL REFERENCES repositories(id),
  number             INTEGER NOT NULL,
  author_login       TEXT NOT NULL,
  author_is_bot      INTEGER NOT NULL CHECK (author_is_bot IN (0, 1)),
  draft              INTEGER NOT NULL CHECK (draft IN (0, 1)),
  created_at         TEXT NOT NULL CHECK (created_at ${TS}),
  updated_at         TEXT NOT NULL CHECK (updated_at ${TS}),
  closed_at          TEXT CHECK (closed_at ${TS}),
  merged_at          TEXT CHECK (merged_at ${TS}),
  additions          INTEGER CHECK (additions >= 0),
  deletions          INTEGER CHECK (deletions >= 0),
  reviews_synced_at  TEXT CHECK (reviews_synced_at ${TS}),
  reviews_etag       TEXT,
  comments_synced_at TEXT CHECK (comments_synced_at ${TS}),
  UNIQUE (repo_id, number)
);
CREATE INDEX idx_pr_created ON pull_requests(repo_id, created_at);
CREATE INDEX idx_pr_merged  ON pull_requests(repo_id, merged_at);
CREATE INDEX idx_pr_closed  ON pull_requests(repo_id, closed_at);

CREATE TABLE pr_reviews (
  id              INTEGER PRIMARY KEY,
  repo_id         INTEGER NOT NULL REFERENCES repositories(id),
  pr_number       INTEGER NOT NULL,
  reviewer_login  TEXT NOT NULL,
  reviewer_is_bot INTEGER NOT NULL CHECK (reviewer_is_bot IN (0, 1)),
  state           TEXT NOT NULL
                  CHECK (state IN ('APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED')),
  submitted_at    TEXT NOT NULL CHECK (submitted_at ${TS})
);
CREATE INDEX idx_review_pr        ON pr_reviews(repo_id, pr_number);
CREATE INDEX idx_review_submitted ON pr_reviews(repo_id, submitted_at);

CREATE TABLE pr_comments (
  id            INTEGER PRIMARY KEY,
  repo_id       INTEGER NOT NULL REFERENCES repositories(id),
  pr_number     INTEGER NOT NULL,
  author_login  TEXT NOT NULL,
  author_is_bot INTEGER NOT NULL CHECK (author_is_bot IN (0, 1)),
  created_at    TEXT NOT NULL CHECK (created_at ${TS})
);
CREATE INDEX idx_comment_pr ON pr_comments(repo_id, pr_number);

CREATE TABLE issues (
  id            INTEGER PRIMARY KEY,
  repo_id       INTEGER NOT NULL REFERENCES repositories(id),
  number        INTEGER NOT NULL,
  author_login  TEXT NOT NULL,
  author_is_bot INTEGER NOT NULL CHECK (author_is_bot IN (0, 1)),
  created_at    TEXT NOT NULL CHECK (created_at ${TS}),
  updated_at    TEXT NOT NULL CHECK (updated_at ${TS}),
  closed_at     TEXT CHECK (closed_at ${TS}),
  UNIQUE (repo_id, number)
);
CREATE INDEX idx_issue_created ON issues(repo_id, created_at);
CREATE INDEX idx_issue_closed  ON issues(repo_id, closed_at);

CREATE TABLE sync_runs (
  id             TEXT PRIMARY KEY,
  repo_full_name TEXT NOT NULL COLLATE NOCASE,
  mode           TEXT NOT NULL CHECK (mode IN ('backfill', 'incremental')),
  status         TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  history_floor  TEXT NOT NULL CHECK (history_floor ${TS}),
  started_at     TEXT NOT NULL CHECK (started_at ${TS}),
  finished_at    TEXT CHECK (finished_at ${TS}),
  stage          TEXT,
  stats_json     TEXT,
  error_code     TEXT,
  error_message  TEXT
);
-- At most one running sync per repository, enforced by the database as well as in code.
CREATE UNIQUE INDEX idx_sync_runs_one_running ON sync_runs(repo_full_name) WHERE status = 'running';

CREATE TABLE insights (
  cache_key      TEXT PRIMARY KEY,
  repo_id        INTEGER NOT NULL REFERENCES repositories(id),
  period_from    TEXT NOT NULL,
  period_to      TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  facts_version  TEXT NOT NULL,
  response_json  TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL,
  output_tokens  INTEGER NOT NULL,
  latency_ms     INTEGER NOT NULL,
  created_at     TEXT NOT NULL CHECK (created_at ${TS})
);
`;
