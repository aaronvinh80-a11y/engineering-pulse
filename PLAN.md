# Engineering Pulse — Implementation Plan

Status: **revision 2, for review**. No application code exists yet.

Engineering Pulse is a small service that syncs pull request, review and issue activity for a
public GitHub repository into SQLite, computes deterministic workflow metrics for a date range,
compares them with the previous period of equal length, and uses Claude to write an
evidence-backed narrative about where the workflow is slowing down.

Decisions already made: demo repository `fastify/fastify`; model `claude-sonnet-5-5`
(configurable); no automatic model fallback; optional API key for costly operations;
single process, single container, SQLite, incremental sync.

---

## 1. Requirements (from the assessment brief)

The assessment PDF is the source of truth. It is private: never copied into the repository and
never committed.

### Mandatory

| ID | Requirement | How we meet it |
|---|---|---|
| R1 | Integrate with at least one external API and fetch enough data to compute something meaningful | GitHub REST API: pull requests, PR details, reviews, PR comments, issues |
| R2 | At least one HTTP endpoint that returns an insight over a given period | `GET /metrics`, `GET /leaderboards`, `GET /trends` with `from`/`to` |
| R3 | A second endpoint where an LLM writes a short narrative: what is interesting or unusual, a root-cause hypothesis where the signal supports one, a confidence score, an evidence chain back to the numbers; the LLM may reason about the data | `GET /insights`: Claude with structured output, server-validated citations and numbers (§7) |
| R4 | Document briefly what each metric means and why it was chosen | §4 here, repeated in README |
| R5 | Queryable over HTTP (curl, HTTPie, Postman) | REST + JSON, examples in README |
| R6 | Runnable locally with clear setup | `.env.example`, `docker compose up`, 60-second quickstart |
| R7 | Web-service best practices, sensible HTTP semantics, production-grade code | §3: validation, status codes, problem+json, rate limits |
| R8 | Read-only personal access token, public data only | Fine-grained PAT, public repositories, no permissions granted |
| R9 | NOTES.md (or README section): how to run, 1–2 paragraph architecture tour, what's next with another day, how AI was used | `NOTES.md` |
| R10 | Submit as a public repo or archive with `.git` | Public GitHub repo, pushed only with explicit approval |

### Preferred / graded qualities

| ID | Item |
|---|---|
| P1 | Lightweight frontend for the demo |
| P2 | TypeScript |
| P3 | A real store for caching and repeat queries |
| P4 | AI engineering at production standard |
| P5 | Correctness: endpoints return what they claim; edge cases handled; numbers reconcile with source data |
| P6 | Code quality: clear boundaries, readable names, no dead code; small and done well |
| P7 | Security: no tokens in repo or logs; no injection or SSRF; untrusted input handled |
| P8 | Performance: reasonable upstream use, caching, no quadratic loops, no event-loop blocking on big payloads |
| P9 | Operability: easy to run and demo, clear moving parts, README quickstart |
| P10 | Judgement: trade-offs and things deliberately not done, explained in notes |
| P11 | Demo: ~10 min live demo, code tour, trade-offs to revisit |

### Priority order

Mandatory requirements first (R1–R10), then correctness and verification (P5), then the
dashboard (P1), then optional polish. If time runs short, the dashboard is trimmed before any
mandatory or correctness work.

### Out of scope (deliberately)

Multiple integrations, private repositories, user accounts, GitHub App/OAuth, webhooks,
schedulers, microservices, Kubernetes, vector databases, LangChain/agent frameworks,
Prometheus/OpenTelemetry exporters, automatic model fallback. Mentioned in NOTES.md where
relevant.

---

## 2. Architecture

```
                ┌──────────────────────────── one Node 22 process ──────────────────────────┐
 Browser ──────▶│ Fastify                                                                   │
 (React SPA,    │  ├─ static: built web/ assets                                             │
  same origin)  │  ├─ /api/v1/*  ── Zod validation ── problem+json errors                   │
 curl ─────────▶│  │     ├─ SyncService ── GitHubClient ─────────────▶ api.github.com        │
                │  │     │     (in-process job, per-repo lock, checkpoints in SQLite)       │
                │  │     ├─ MetricsService (pure functions over rows from SQLite)            │
                │  │     └─ InsightService ── fact sheet ── Claude (structured output)       │
                │  │                          └─ validator ── renderer ── insight cache      │
                │  └─ SQLite (better-sqlite3, WAL) on a mounted volume                       │
                └───────────────────────────────────────────────────────────────────────────┘
```

**Key decisions**

1. **One process, one container.** Fastify serves the API and the built SPA; `docker compose up`
   runs one service with a volume for the SQLite file.
2. **Ingest, then compute.** Analytics never call GitHub. Sync writes normalized rows to SQLite;
   every analytics request reads SQLite. Reproducible numbers, safe rate-limit use, fast repeats.
3. **Explicit, incremental, idempotent sync** with tracked coverage and freshness (§5).
4. **Deterministic metrics; the LLM only interprets.** The LLM never computes or types numbers
   that reach the client: prose refers to facts by placeholder and the server fills in values (§7).
5. **Pure metric functions** take plain arrays and a window and return plain objects. No I/O.
6. **Shared contracts.** Zod schemas for the public API live in `shared/`, used by server and web.

**Packaging decisions (Phase 5)**

- Multi-stage `Dockerfile`: production `node_modules` and the compiled `dist` are built in stages
  on the same `node:22-bookworm-slim` base as the runtime, so better-sqlite3's native binary
  matches. The image runs as the non-root `node` user; only `/data` (a volume) is writable.
- The healthcheck lives in the image (`/readyz` via Node's `fetch`, since the slim image has no
  curl), so `docker run` and `docker compose` both get it.
- `compose.yaml` publishes the port on `127.0.0.1` only, runs with a read-only root filesystem,
  no capabilities and `no-new-privileges`, and forces `HOST`, `PORT` and `DATABASE_PATH` so a
  local `.env` cannot point the database outside the volume.
- CI builds the image and runs `scripts/docker-smoke.sh` (mocked: placeholder token, no real API
  calls).

**Repository layout (npm workspaces)**

```
shared/            Zod schemas and inferred types for the public API contract
server/src/
  config.ts        env parsing with Zod; fails fast without echoing values
  app.ts           buildApp(deps) – used by server.ts and tests
  server.ts        process entry, graceful shutdown
  db/              connection, migrations/*.sql, repositories (prepared statements)
  github/          client (fetch, pagination, rate limits, ETags), response schemas, sync
  metrics/         window, stats, pull-requests, reviews, issues, compare, leaderboards, trends
  insights/        facts, prompt, llm, validate, render, service
  routes/          health, repos, syncs, metrics, leaderboards, trends, insights
  http/            problem+json errors, auth, rate limiting, security headers
server/test/       unit + route tests; fixtures/ with hand-calculated worksheets
server/eval/       LLM evaluation cases and runner
server/scripts/    verify.ts (live reconciliation against GitHub Search)
web/src/           Vite + React + Tailwind + Recharts dashboard
```

**Library choices**

| Choice | Why | Trade-off |
|---|---|---|
| Fastify | Schema-first, fast, helmet/rate-limit/static plugins, `inject()` for tests | — |
| better-sqlite3 | Mature, fast, prepared statements, simple synchronous API | Synchronous calls block the event loop; acceptable because queries are indexed and range-bounded. Native module: Docker build must match the platform. `node:sqlite` is still experimental on Node 22. |
| Native `fetch` | No HTTP dependency | ~150 lines of pagination/retry/ETag code we own and test |
| `@anthropic-ai/sdk`, `messages.create` + `zodOutputFormat` | Schema-constrained JSON; the server parses and validates it with Zod itself | Some JSON Schema constraints (e.g. numeric bounds) are not enforced by the API, so the server validates again with Zod |
| Vitest, pino | TS-native tests; structured logs with redaction | — |

---

## 3. API contracts

Base path `/api/v1`. JSON. Errors use RFC 9457 `application/problem+json` with a stable `code`:

```json
{ "type": "about:blank", "title": "Requested range is not synced", "status": 409,
  "code": "RANGE_NOT_SYNCED",
  "detail": "fastify/fastify history starts 2026-06-08; the previous period starts 2026-05-11",
  "requestId": "req-1a2b" }
```

### Common analytics query parameters

| Param | Format | Default | Rules |
|---|---|---|---|
| `from` | `YYYY-MM-DD` (UTC) | `to − 27 days` | inclusive |
| `to` | `YYYY-MM-DD` (UTC) | yesterday (UTC) | inclusive; not after today; `from ≤ to` |
| range | — | 28 days | 1 ≤ days ≤ 180 |
| `includeBots` | boolean | `false` | |

The default ends **yesterday** so the default period is made of complete days. Ranges that
include today are allowed and flagged `partial`.

Path params are validated against GitHub naming rules
(`owner: ^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`, `repo: ^[A-Za-z0-9._-]{1,100}$`, not `.`/`..`).

### Endpoints

| Method & path | Purpose | Success | Notable errors |
|---|---|---|---|
| `GET /healthz` | Liveness | 200 | — |
| `GET /readyz` | DB reachable, migrations applied | 200 | 503 |
| `GET /api/v1/repos` | Synced repositories with coverage and freshness | 200 | — |
| `POST /api/v1/repos/{owner}/{repo}/syncs` 🔑 | Start sync. Body `{ "historyDays": 1..365 }` (default 180) | 202 + `Location: /api/v1/syncs/{id}`; an already-running job for the repo is returned instead of a new one | 400, 401, 403 `REPO_NOT_ALLOWED` (allowlist) / `REPO_NOT_PUBLIC` (private repos are refused), 404 `REPO_NOT_FOUND`, 429; upstream failures while validating the repo: 502 `UPSTREAM_AUTH_FAILED`/`UPSTREAM_ERROR`, 503 `UPSTREAM_RATE_LIMITED` + `Retry-After`, 504 `UPSTREAM_TIMEOUT` |
| `GET /api/v1/syncs/{id}` | Job status, stage, counts, error code | 200 | 400 (not a UUID), 404 `SYNC_NOT_FOUND` |
| `GET /api/v1/repos/{owner}/{repo}/metrics` | Summary metrics, current vs previous | 200 | 400 `VALIDATION_ERROR` (format) / `INVALID_RANGE` (range rules), 404 `REPO_NOT_SYNCED`, 409 `RANGE_NOT_SYNCED` |
| `GET /api/v1/repos/{owner}/{repo}/leaderboards?limit=10` | Top authors and reviewers (`limit` 1–50) | 200 | same |
| `GET /api/v1/repos/{owner}/{repo}/trends` | Weekly buckets for charts | 200 | same |
| `GET /api/v1/repos/{owner}/{repo}/insights` | LLM narrative, hypotheses, evidence | 200 | same + 401 (refresh without key), 502 `LLM_OUTPUT_INVALID` / `LLM_REFUSED`, 503 `LLM_NOT_CONFIGURED` / `LLM_UNAVAILABLE`, 504 `LLM_TIMEOUT`, 429 |

🔑 = protected when `API_KEY` is set (`Authorization: Bearer …`). `GET /insights?refresh=true`
(bypass cache) is also protected. Without `API_KEY` the service is open; README states that this
is only suitable for local use, because anyone who can reach the port can spend the GitHub rate
limit and the Anthropic budget.

`GET /insights` returns the cached validated insight when one exists for the same snapshot
(§7.8), so repeated calls are cheap and consistent.

### Response envelope (analytics)

```json
{
  "meta": {
    "repo": "fastify/fastify",
    "period":         { "from": "2026-11-07", "to": "2026-12-04", "days": 28, "partial": false },
    "previousPeriod": { "from": "2026-10-10", "to": "2026-11-06", "days": 28 },
    "includeBots": false,
    "excludedBotRecords": 41,
    "coverage": {
      "historyStart":   "2026-06-08T00:00:00Z",
      "completeThrough":"2026-12-05T17:58:02Z",
      "complete": true,
      "lastSync": { "id": "…", "status": "succeeded", "finishedAt": "2026-12-05T18:02:11Z" }
    },
    "warnings": []
  },
  "data": { }
}
```

Completeness rules (never return incomplete data as complete). Each endpoint checks the data
it needs: metrics need the previous period, so their 409 applies from its start; leaderboards
and trends cover the period only (`previousPeriod: null`), so they need only that.

- Previous period starts before `historyStart` → **409** `RANGE_NOT_SYNCED`.
- Repo never fully synced → **404** `REPO_NOT_SYNCED` (or 409 `RANGE_NOT_SYNCED` while the first
  sync runs).
- Period ends after `completeThrough` (data is older than the end of the range, e.g. range
  includes today) → **200** with `coverage.complete = false` and a warning naming the gap. The
  dashboard shows a banner; the insight fact sheet carries the flag and the model must caveat it.
- Last sync failed → data from the last *successful* sync is served, `lastSync` shows the failure
  and a warning is added.

### `metrics` data

Every metric is a `Comparison`:

```json
"cycleTimeHours": {
  "current":  { "p50": 31.5, "p75": 70.2, "p90": 140.0, "n": 42 },
  "previous": { "p50": 22.0, "p75": 51.0, "p90": 98.3, "n": 38 },
  "delta": { "p50": 9.5 }, "deltaPct": { "p50": 43.2 },
  "lowSample": false
}
```

Counts are compared as `{ current, previous, delta, deltaPct }`; rates and shares as
`{ current: { value, n }, previous: { value, n }, delta, deltaPct, lowSample }` with values as
fractions 0–1 rounded to three decimals. The full response contract is the Zod schema
`MetricsResponseSchema` in `shared/src/analytics.ts`.

Statistics are `null` when `n = 0`; `deltaPct` is `null` when the previous value is 0 or null;
`lowSample` is true when either side has `n < 5`.

### `insights` data

```json
{
  "status": "ok",
  "summary": "Median time to first review rose from 8.1 to 19.4 hours while ...",
  "observations": [
    { "text": "Median time to first review rose from 8.1 to 19.4 hours.",
      "direction": "increased",
      "evidence": [ { "factId": "pr.timeToFirstReviewHours.p50", "label": "...", "current": 19.4, "previous": 8.1, "n": 42 } ] }
  ],
  "hypotheses": [
    { "statement": "Review capacity may be concentrated: ...",
      "confidence": { "level": "medium", "score": 0.6, "capped": true, "capReasons": ["SINGLE_SUPPORTING_FACT"] },
      "rationale": "...",
      "supportingEvidence":   [ { "factId": "reviews.topReviewerShare", "...": "..." } ],
      "contradictingEvidence":[ ],
      "alternativeExplanations": ["Holiday period reduced overall activity ..."],
      "howToVerify": "Compare per-reviewer review counts week by week ..."
    }
  ],
  "caveats": ["Draft time is counted as waiting time ..."],
  "versions": { "model": "claude-sonnet-5-5", "prompt": "1", "outputSchema": "1", "facts": "1" },
  "generatedAt": "...",
  "cached": true
}
```

`status` is `ok` or `insufficient_data` (§7.6). All numbers and evidence values in the response
are rendered by the server from the fact sheet.

---

## 4. Metrics and exact semantics

### Windows

- `from`/`to` are UTC calendar dates, both inclusive. The window is the half-open interval
  `W = [from 00:00Z, (to + 1 day) 00:00Z)`, length `L`.
- Previous period `P = [W.start − L, W.start)`.
- An event with timestamp `t` is in W when `W.start ≤ t < W.end`.

### Populations and filters

- **Bot:** `user.type == "Bot"` or login ending `[bot]`. Excluded by default from every metric
  and leaderboard (`includeBots=true` to include); excluded count in `meta.excludedBotRecords`.
- **Deleted users:** GitHub returns `null` users; stored as login `ghost`, treated as human.
- **Qualifying review:** a submitted review (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, or
  `DISMISSED`, never `PENDING`) by a non-bot user other than the PR author. A dismissed review
  still counts: the feedback happened; GitHub only changes its state later.
- **Human feedback:** a qualifying review **or** a PR conversation comment by a non-bot user
  other than the author.
- Issues exclude pull requests (the issues endpoint returns both).

### Data quality rules

- Records missing a required timestamp (`created_at`; `submitted_at` for reviews) are rejected at
  ingestion and counted in sync stats (`rejectedRecords`), never stored with invented values.
- A duration that would be negative (e.g. a review timestamp before PR creation, which happens
  with imported or transferred history) is excluded from that statistic and counted in
  `data.anomalies`; it is not clamped to 0.
- The same GitHub record appearing twice (overlapping pages, retries) is stored once (primary key
  is the GitHub ID; writes are upserts).
- A reviewer submitting several reviews on one PR: each review counts in `reviewsSubmitted`; the
  first one defines `first_review_at`; `prsReviewed` counts distinct PRs.

### Statistics

- Durations in hours, computed unrounded, rounded to one decimal in responses.
- Percentiles use linear interpolation between closest ranks ("type 7"): for sorted
  `x[0..n−1]` and quantile `q`, `h = (n−1)q`, `Q = x[⌊h⌋] + (h − ⌊h⌋)(x[⌈h⌉] − x[⌊h⌋])`.
  Empty → `null`. `n = 1` → that value.
- Every statistic reports `n`. `delta = current − previous`;
  `deltaPct = delta / previous × 100` when `previous > 0`, else `null`.

### Pull request flow

| Metric | Population | Definition | Why |
|---|---|---|---|
| `prsOpened` | `created_at ∈ W` | count | Demand entering the pipeline |
| `prsMerged` | `merged_at ∈ W` (regardless of when created) | count | Throughput |
| `prsClosedUnmerged` | `closed_at ∈ W`, `merged_at` null | count | Abandoned or rejected work |
| `cycleTimeHours` p50/p75/p90 | merged in W | `merged_at − created_at` | End-to-end lead time |
| `mergedByFeedback` | merged in W | counts and shares of three disjoint groups: **reviewed** (≥1 qualifying review before merge), **commented only** (human feedback but no qualifying review), **no human feedback** | Separates "never formally reviewed" from "nobody looked at all" |
| `cycleTimeByFeedback` | each group above | p50 cycle time per group | Shows whether unreviewed merges are fast-tracked trivia or something else |
| `timeToFirstReviewHours` p50/p90 | **reviewed** merged PRs only | `first_review_at − created_at` | Time waiting for a reviewer |
| `reviewToMergeHours` p50/p90 | **reviewed** merged PRs only | `merged_at − first_review_at` | Rework, approval and merge latency |
| `changesRequestedRate` | reviewed merged PRs | share with ≥1 `CHANGES_REQUESTED` | Rework signal |
| `prSizeLines` p50 | merged in W | `additions + deletions` | Size drives review time |
| `cycleTimeBySize` | merged in W | p50 cycle time per bucket XS ≤10, S ≤100, M ≤500, L ≤1000, XL >1000 lines | Tests "large PRs are slow" |
| `openPrBacklog` | open at `W.end`: `created_at < W.end` and (`closed_at` null or `≥ W.end`) | count; count older than 7 days | Work in progress, stale work |
| `awaitingFirstReview` | open at `W.end`, no qualifying review before `W.end` | count, p50 age | Unreviewed queue |

**Cycle time decomposition.** For each *reviewed* PR,
`cycle time = time to first review + review to merge` exactly. The decomposition is computed only
for reviewed PRs; unreviewed merges are reported as their own groups with their own cycle time,
never imputed or mixed in. Medians of the two parts do not sum to the median of the whole; the
API and narrative never imply they do.

**Why only merged PRs for review timing:** open PRs have not finished waiting (right-censored).
Mixing them in would bias medians downward. The censored part is shown separately by
`awaitingFirstReview`.

**PRs created before the range but merged in it** count in `prsMerged` and every merged-PR metric,
with their full cycle time (which may start before W). This is the standard throughput view; it
is stated in the README.

### Reviews

| Metric | Definition |
|---|---|
| `reviewsSubmitted` | qualifying reviews with `submitted_at ∈ W` (PR may be open, merged or closed) |
| `prsReviewed` | distinct PRs with a qualifying review in W |
| `activeReviewers` | distinct reviewers in W |
| `topReviewerShare`, `top2ReviewerShare` | share of `reviewsSubmitted` by the top 1 / top 2 reviewers (ties broken by login) |

### Issues

| Metric | Definition |
|---|---|
| `issuesOpened` / `issuesClosed` | `created_at ∈ W` / `closed_at ∈ W` |
| `issueNetFlow` | `issuesOpened − issuesClosed` (positive = backlog growing) |
| `issueTimeToCloseHours` p50 | issues closed in W: `closed_at − created_at` |
| `openIssueBacklog` | open at `W.end` (same rule as PRs) |

### Leaderboards and trends

- Top authors: merged PRs per author in W. Top reviewers: qualifying reviews in W, with approvals,
  changes requested and distinct PRs reviewed. Ties broken by login ascending.
- Trends: 7-day buckets aligned to `W.start`, last bucket flagged `partial` if shorter:
  `prsOpened`, `prsMerged`, p50 `cycleTimeHours`, p50 `timeToFirstReviewHours`, `reviewsSubmitted`.

### Implementation decisions (Phase 3)

- **Bots are filtered by the actor of each record.** `includeBots=false` drops bot-authored PRs
  and issues and bot reviews. A human's review of a bot's PR still counts as review activity.
  Feedback groups, time to first review and `awaitingFirstReview` always require a human review,
  whatever `includeBots` says: they measure waiting for people, and a bot that comments within
  seconds would otherwise hide the wait.
- **`excludedBotRecords`** counts, for the current period, bot-authored PRs and issues created,
  closed or merged in it or open at its end, plus bot reviews submitted in it.
- **Feedback group `unknown`.** A merged PR without a review before the merge whose comments were
  never fetched cannot be classified; it is reported as `unknown` and left out of the shares
  instead of being guessed. A completed sync fetches those comments, so this is normally 0.
- **Anomalies** are reported per period: `negativeDurations` per statistic and `sizeUnknown`
  (merged PRs without a fetched size, excluded from size statistics).
- **`awaitingFirstReview`** is a count comparison plus a separate p50 age comparison
  (`awaitingFirstReviewAgeHours`); `openPrBacklogOlderThan7Days` is its own count comparison.
- **Reviews on PRs closed before the range** are still loaded and counted when submitted in it:
  the analytics store loads reviews by `submitted_at`, separately from PRs.
- **Rounding** is half away from zero, symmetric for negative values; deltas are computed from
  unrounded values.
- **Login order** for ties uses plain code-unit comparison, not the server locale.
- **Migration 002** indexes `sync_runs(repo_full_name, started_at)`, since every analytics
  response reports the repository's latest sync.

### Historical limitations of GitHub's current-state data

GitHub's REST resources describe the *current* state, not a history. Consequences:

- **Reopened issues/PRs:** only the latest `closed_at` exists. An item closed in W, reopened and
  closed again later counts in the later period. Backlog-at-`W.end` can be wrong for items that
  were closed then reopened around `W.end`.
- **Drafts:** only the current `draft` flag exists, not "ready for review" time, so draft time
  counts as waiting time in cycle time and time to first review.
- **Size:** `additions`/`deletions` are the current diff; for merged PRs this is the merged diff,
  not the size when review started.
- **Users:** renamed users appear under their current login; deleted users appear as `ghost`.
- **Deleted data:** deleted comments or reviews are gone; we cannot count them.
- **Bot detection** depends on GitHub marking accounts as bots; unmarked automation counts as
  human.

These are listed in README and in the insight `caveats` where relevant.

### Correctness verification

- Hand-calculated fixtures (§9) for every metric.
- `npm run verify` reconciles counts with GitHub Search (§9).

---

## 5. Data ingestion and sync

### What is fetched

| Data | Endpoint | Strategy |
|---|---|---|
| Repo metadata | `GET /repos/{o}/{r}` | Each sync; validates existence (404 → `REPO_NOT_FOUND`) |
| PRs changed since cursor | `GET /repos/{o}/{r}/pulls?state=all&sort=updated&direction=desc&per_page=100` | Page until `updated_at < cursor` |
| All open PRs | `GET /repos/{o}/{r}/pulls?state=open&per_page=100` | Every sync, so long-idle open PRs are in the backlog |
| PR size | `GET /repos/{o}/{r}/pulls/{n}` | Merged PRs without size yet |
| Reviews | `GET /repos/{o}/{r}/pulls/{n}/reviews` | See "review refresh" below; full list per PR, replaced atomically |
| PR comments | `GET /repos/{o}/{r}/issues/{n}/comments` | Only merged PRs with no qualifying review **before the merge**, to split "commented only" from "no human feedback". Only author, timestamp and ID are stored |
| Issues changed since cursor | `GET /repos/{o}/{r}/issues?state=all&since=…&per_page=100` | Drop items with `pull_request` before validation (they are not counted as rejected) |
| All open issues | `GET /repos/{o}/{r}/issues?state=open&per_page=100` | Every sync |

### Coverage, freshness and checkpoints

Per repository we store:

- `history_start`: data is complete for activity on or after this instant.
- `complete_through`: the **start time** of the last successful sync. Anything that happened
  before it is in the database; anything after may not be.
- `cursor` for incremental listing = `complete_through − 5 minutes` (overlap absorbs clock skew
  and pagination shifts; duplicates are harmless because writes are upserts).

Why this is complete: any PR or issue created, merged, closed, commented or reviewed after the
cursor has `updated_at` after the cursor, so it appears in the "changed since" listing. Long-idle
open items are covered by the "all open" listings.

### Sync algorithm

1. Acquire the per-repo lock (in-process); if a run exists, return it.
2. Record `sync_runs` row `running`, `started_at = now`.
3. Decide the mode: **backfill** when the requested history floor is earlier than
   `history_start` or there is no successful sync (list down to the floor); otherwise
   **incremental** (list down to the cursor).
4. Stages: repo → PR listings → issue listings → PR details → reviews → comments. Each page is
   parsed with Zod and upserted inside one transaction.
5. Per-PR derived work (reviews, size, comments) updates the PR's `*_synced_at` in the same
   transaction as its rows, so a PR is either fully refreshed or not.
6. Only when every stage succeeds: in one transaction, set `history_start` (backfill),
   `complete_through = started_at`, run status `succeeded`. **Checkpoints never move on failure.**
7. On failure: status `failed` with a sanitized `error_code`; rows already written stay (they are
   correct, just not proven complete); coverage is unchanged, so the next run repeats the work.

Retrying is always safe: all writes are idempotent upserts keyed by GitHub IDs, review sets are
replaced per PR, and checkpoints only move after success.

### Review refresh (new reviews on already-synced PRs)

A PR's reviews are refetched when **any** of these holds:

- the PR's `updated_at` is later than its `reviews_synced_at` (GitHub updates `updated_at` when
  activity happens on the PR; checked live in Phase 2: 0 of 455 reviewed fastify PRs had a review
  after `updated_at`, see `NOTES.md`);
- the PR is open; or it closed within the last 7 days (safety net if the assumption above has
  gaps).

Refetches send `If-None-Match` with the stored ETag. A `304 Not Modified` does not count against
the GitHub primary rate limit (consistent with the Phase 2 measurement), so the safety net is cheap.

### Interruption, rate limits and failures

- On startup, any `running` sync is marked `failed` with `INTERRUPTED`. On graceful shutdown,
  running syncs are aborted and marked the same way.
- Each request: 15 s timeout; up to 3 attempts with exponential backoff and jitter on 5xx and
  network errors.
- Rate limits: read `x-ratelimit-remaining`/`x-ratelimit-reset` and `retry-after`. On secondary
  limits wait `retry-after` (bounded). If the primary limit is exhausted and reset is more than
  60 s away, fail the run with `UPSTREAM_RATE_LIMITED` and report the reset time.
- Pagination follows `Link` headers only if the URL origin is `https://api.github.com`. Request
  URLs are built from encoded path segments; empty, `.` and `..` segments are refused.
- Concurrency for per-PR calls: 4.

### Expected cost

Measured on fastify/fastify on 2026-12-06 (live GitHub; details in `NOTES.md`). A 180-day backfill
took 883 requests and 158 s. An immediate incremental re-sync took 169 requests in 34 s; 161 of
them were `304` review re-checks, and the primary rate-limit budget fell by only 8.

---

## 6. Database schema (SQLite)

Migrations are plain SQL held in TypeScript modules (`server/src/db/migrations/NNN_name.ts`) so
they ship in the compiled build with no copy step. They are applied in order at startup, each in
its own transaction with its `schema_migrations` row; a database newer than the build is refused.
Pragmas: `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000`.

Implementation notes (Phase 1):

- **One timestamp format.** Every stored timestamp is `YYYY-MM-DDTHH:mm:ss.sssZ`
  (`Date#toISOString()`), enforced by a `CHECK … GLOB` on each column. SQLite compares text, and
  GitHub's `…:00Z` sorts after `…:00.000Z`, so mixed formats would break range queries.
- **Idempotent writes.** PR and issue upserts skip rows older than the stored `updated_at`;
  re-listing a PR never clears its size or review bookkeeping.
- **One running sync per repository** is also enforced by a partial unique index
  (`WHERE status = 'running'`).
- **Coverage never shrinks:** `history_start` only moves earlier and `complete_through` only moves
  later, in the same transaction that marks the run `succeeded`.
- The schema below is abbreviated; the migration adds `CHECK` constraints for booleans, review
  states and sync statuses.

```sql
CREATE TABLE repositories (
  id               INTEGER PRIMARY KEY,           -- GitHub repo id
  owner            TEXT NOT NULL,
  name             TEXT NOT NULL,
  full_name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  default_branch   TEXT NOT NULL,
  history_start    TEXT,                          -- complete from
  complete_through TEXT,                          -- start of last successful sync
  last_sync_id     TEXT
);

CREATE TABLE pull_requests (
  id                 INTEGER PRIMARY KEY,         -- GitHub PR id
  repo_id            INTEGER NOT NULL REFERENCES repositories(id),
  number             INTEGER NOT NULL,
  author_login       TEXT NOT NULL,
  author_is_bot      INTEGER NOT NULL,
  draft              INTEGER NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  closed_at          TEXT,
  merged_at          TEXT,
  additions          INTEGER,                     -- null until detail fetched
  deletions          INTEGER,
  reviews_synced_at  TEXT,
  reviews_etag       TEXT,
  comments_synced_at TEXT,
  UNIQUE (repo_id, number)
);
CREATE INDEX idx_pr_created ON pull_requests(repo_id, created_at);
CREATE INDEX idx_pr_merged  ON pull_requests(repo_id, merged_at);
CREATE INDEX idx_pr_closed  ON pull_requests(repo_id, closed_at);

CREATE TABLE pr_reviews (
  id              INTEGER PRIMARY KEY,            -- GitHub review id
  repo_id         INTEGER NOT NULL REFERENCES repositories(id),
  pr_number       INTEGER NOT NULL,
  reviewer_login  TEXT NOT NULL,
  reviewer_is_bot INTEGER NOT NULL,
  state           TEXT NOT NULL,
  submitted_at    TEXT NOT NULL
);
CREATE INDEX idx_review_pr        ON pr_reviews(repo_id, pr_number);
CREATE INDEX idx_review_submitted ON pr_reviews(repo_id, submitted_at);

CREATE TABLE pr_comments (                        -- metadata only, never bodies
  id             INTEGER PRIMARY KEY,             -- GitHub comment id
  repo_id        INTEGER NOT NULL REFERENCES repositories(id),
  pr_number      INTEGER NOT NULL,
  author_login   TEXT NOT NULL,
  author_is_bot  INTEGER NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_comment_pr ON pr_comments(repo_id, pr_number);

CREATE TABLE issues (
  id            INTEGER PRIMARY KEY,
  repo_id       INTEGER NOT NULL REFERENCES repositories(id),
  number        INTEGER NOT NULL,
  author_login  TEXT NOT NULL,
  author_is_bot INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  closed_at     TEXT,
  UNIQUE (repo_id, number)
);
CREATE INDEX idx_issue_created ON issues(repo_id, created_at);
CREATE INDEX idx_issue_closed  ON issues(repo_id, closed_at);

CREATE TABLE sync_runs (
  id             TEXT PRIMARY KEY,                -- UUID
  repo_full_name TEXT NOT NULL,
  mode           TEXT NOT NULL CHECK (mode IN ('backfill','incremental')),
  status         TEXT NOT NULL CHECK (status IN ('running','succeeded','failed')),
  history_floor  TEXT NOT NULL,
  started_at     TEXT NOT NULL,
  finished_at    TEXT,
  stage          TEXT,
  stats_json     TEXT,                            -- counts, requests, 304s, rejected records, rate limit left
  error_code     TEXT,
  error_message  TEXT                             -- sanitized; never headers or tokens
);

CREATE TABLE insights (
  cache_key      TEXT PRIMARY KEY,                -- see §7.8
  repo_id        INTEGER NOT NULL REFERENCES repositories(id),
  period_from    TEXT NOT NULL,
  period_to      TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  facts_version  TEXT NOT NULL,
  response_json  TEXT NOT NULL,                   -- validated, rendered insight only
  input_tokens   INTEGER NOT NULL,
  output_tokens  INTEGER NOT NULL,
  latency_ms     INTEGER NOT NULL,
  created_at     TEXT NOT NULL
);
```

---

## 7. LLM insight design

Pipeline: metrics for W and P → **fact sheet** → deterministic sufficiency check → prompt →
Claude (`messages.create` with a Zod output format) → **validation** → **rendering** → cache →
response.

### 7.1 Model configuration

- Default `ANTHROPIC_MODEL=claude-sonnet-5-5`. The ID was checked against Anthropic's models
  overview page on 2026-12-05 (Sonnet 5.5: adaptive thinking, default effort `high`, structured
  outputs supported). Phase 4 confirms it with one live request.
- `ANTHROPIC_EFFORT` default `medium`, set explicitly; the eval harness (§9) is used to decide
  whether `high` is worth the extra latency and cost.
- Adaptive thinking (the model's default) lets it reason over the facts before answering.
- **No automatic model fallback.** A refusal returns 502 `LLM_REFUSED`. Anthropic's SDK guidance
  suggests server-side refusal fallbacks by default; they are deliberately not configured, so the
  model named in the response is always the configured one.
- Sonnet 5.5 does not accept non-default `temperature`, so output is not deterministic.
  Reproducibility comes from caching validated output per snapshot and from versioned eval runs,
  not from sampling settings.
- Timeout 60 s; SDK retries 2 (429, 5xx, connection errors); `max_tokens` 16,000 (thinking
  counts towards it; see §7.11).

### 7.2 Fact sheet

A flat list of scalar facts built only from the deterministic metrics:
`{ id, label, value, unit, n?, lowSample? }` (precision follows from the unit), e.g.
`pr.cycleTimeHours.p50.current`, `pr.cycleTimeHours.p50.previous`,
`pr.cycleTimeHours.p50.deltaPct`, `reviews.topReviewerShare`.
Values are rounded to `precision` before they go into the sheet. It also includes:

- derived facts the model may want but must not compute itself (shares; deltas; relative
  changes);
- a short list of notable PRs by number (the three slowest merged, three largest merged and three
  longest waiting for a first review) with numeric fields only;
- coverage flags (`coverage.complete`, `period.partial`) and data-quality counts.

`factsVersion` changes whenever metric definitions change.

### 7.3 Untrusted text stays out

Only numbers, fact ids and PR numbers go into the prompt; no logins (see §7.11). PR titles,
bodies, comments and commit messages are never stored or sent. Trade-off: less qualitative
context, far smaller prompt-injection surface. All output is rendered as text.

### 7.4 Output schema (versioned, `outputSchema` v1)

```
status: "ok" | "insufficient_data"
insufficientDataReason: string | null
summary: string                                   // ≤ 3 sentences, placeholders for numbers
observations[]: { text, direction: increased|decreased|flat|n/a, factIds[] }      // facts only
hypotheses[]: {
  statement,                                      // phrased as a possibility, not a cause
  supportingEvidence[]:   { factId, claimedValue },
  contradictingEvidence[]:{ factId, claimedValue },
  alternativeExplanations[] (≥1),
  confidenceScore: 0..1,                          // server derives the level (§7.7)
  rationale, howToVerify
}
caveats[]: string
```

Observations (what the data shows) and hypotheses (inferred explanations) are separate fields.
Each hypothesis must name at least one alternative explanation and how it could be checked.

**Numbers in prose:** text fields may not contain digits. Numbers appear only as placeholders
`{{fact:<id>}}`, which the server replaces with the authoritative value and unit. PR references
use `{{pr:<number>}}` and must be PRs in the fact sheet. This makes it impossible for a
hallucinated number to reach the client through prose.

### 7.5 Validation (all server-side, deterministic)

1. Zod parse of the model output (also catches constraints the API does not enforce).
2. Every `factId` and every placeholder refers to a fact in the sheet; every `{{pr:n}}` is listed.
3. **Numerical claims:** each `claimedValue` must equal the fact's value (both at the fact's
   precision). A mismatch means the model misread the data and fails validation.
4. **Direction claims:** an observation's `direction` must agree with the sign of the cited
   delta (|deltaPct| < 5 → `flat`).
5. No digits in prose outside placeholders.
6. Every hypothesis has ≥1 supporting fact and ≥1 alternative explanation.
7. Confidence caps (below) are applied; `capped` and `capReasons` are recorded.

On failure: one retry with the list of validation errors appended to the conversation; a second
failure returns 502 `LLM_OUTPUT_INVALID`. Validation failures are logged with error types (not
content) and counted.

Lexical causal-language checks ("caused", "due to", "because") are an **eval** metric (§9), not a
hard validation rule: wording alone is too blunt to reject on.

### 7.6 Insufficient data

Before calling the model, the server returns `status: insufficient_data` without an LLM call
when either period has fewer than 5 merged PRs **and** fewer than 5 qualifying reviews (too
little activity to compare). The model may also return `insufficient_data` itself when facts are
too weak or contradictory; that is a valid answer, not an error.

### 7.7 Confidence

Confidence is a **heuristic rating of evidence strength**, not a calibrated probability. The
response says so, and the UI labels it "evidence strength". The model proposes a score using a
rubric in the prompt; the server then applies deterministic caps and derives the level:

| Cap | Rule | Rationale |
|---|---|---|
| `LOW_SAMPLE` → max `low` (0.4) | any supporting fact has `n < 5` on either side | medians of tiny samples swing wildly |
| `SINGLE_SUPPORTING_FACT` → max `medium` (0.7) | only one supporting fact | one signal cannot separate cause from coincidence |
| `CONTRADICTING_EVIDENCE` → one level down | any contradicting fact cited | the model itself found counter-evidence |
| `INCOMPLETE_COVERAGE` → max `medium` | `coverage.complete = false` or `period.partial` | data may change after the next sync |

Limitations (documented): thresholds are judgement calls, not fitted; caps only lower
confidence, never raise it; they treat facts as independent even when two facts derive from the
same PRs; a strong single signal may be under-rated.

### 7.8 Versioning and caching

- `PROMPT_VERSION`, `OUTPUT_SCHEMA_VERSION`, `FACTS_VERSION` are constants in code and are
  returned in every insight.
- Cache key = SHA-256 of canonical JSON of: fact sheet snapshot (values, so new sync data or
  definition changes produce a new key), model, effort, prompt version, schema version.
- Only validated, rendered insights are cached. Failures are never cached.

### 7.9 Provider failures

Timeout → 504 `LLM_TIMEOUT`; rate limit / overload / 5xx after SDK retries → 503
`LLM_UNAVAILABLE` with `Retry-After` when known; refusal → 502 `LLM_REFUSED`; `max_tokens` stop →
502 `LLM_OUTPUT_INVALID`. No API key → 503 `LLM_NOT_CONFIGURED`. The service never substitutes a
template or "AI-looking" text for a failed call; deterministic endpoints keep working.

### 7.10 Logging

Per call: model, effort, versions, input/output tokens, latency, cache hit, validation outcome
and retry count. Never prompt text, model output text or keys.

### 7.11 Implementation decisions (Phase 4)

- **`messages.create` instead of `messages.parse`.** `parse` throws when the output fails its Zod
  schema, which would skip the one corrective retry of §7.5. The server sends the same Zod output
  format (`zodOutputFormat`) and then parses the JSON and runs every check itself, so a schema
  failure is retried like any other validation failure.
- **The retry** appends the assistant turn exactly as returned (thinking blocks included) and a
  user turn listing the validation errors by path. Errors name fact ids, never content.
- **The model proposes only `confidenceScore`.** The server derives the level from the score
  (low ≤ 0.4 < medium ≤ 0.7 < high) after the caps, so level and score can never disagree.
- **Direction** is checked against the first fact id of an observation: from its `deltaPct` when
  present, otherwise from current vs previous; under 5 % change is `flat`. Facts without a
  comparison (e.g. a notable PR's cycle time) must be `not_applicable`.
- **Units.** Rates and shares are stated in percent, their changes in percentage points, so the
  model never has to convert a fraction. Facts whose value is null are left out of the sheet.
- **No logins in the prompt.** Leaderboard concentration is given as shares
  (`reviews.topReviewerShare`, `top2ReviewerShare`); names add no evidence and are personal data.
- **No derived ratios** such as XL vs S median cycle time: the per-bucket medians and their
  changes are in the sheet, and every derived number is one more figure the model could misuse.
- **Sufficiency check** counts merged PRs and qualifying reviews per period (§7.6); the answer
  has `source: "sufficiency_check"` and no model or effort in its versions.
- **`max_tokens` 16,000.** Adaptive thinking cannot be switched off on Sonnet 5.5 and counts
  towards the limit; 8,000 risked cutting off the answer. A `max_tokens` stop is still a 502.
- **Concurrent identical requests share one model call** (in-process map keyed by cache key).
- **503 `LLM_NOT_CONFIGURED`** is returned whenever no key is set, before the coverage checks:
  the endpoint cannot answer either way. The metric endpoints are unaffected.
- **Eval cases are TypeScript generators** over synthetic datasets rather than JSON fact sheets,
  so they stay valid when the fact sheet changes and exercise the real fact-sheet builder.

---

## 8. Security and performance risks

| Risk | Mitigation |
|---|---|
| Token leakage | Env only; `.env` ignored; `.env.example` placeholders; pino `redact`; config errors name the variable, never the value; upstream errors mapped to sanitized codes |
| SSRF | Fixed `https://api.github.com`; owner/repo validated and URL-encoded; `Link` URLs only from that origin; no user-supplied URLs |
| SQL injection | Prepared statements only |
| Prompt injection | No free text from GitHub in prompts; schema-constrained output; placeholder rendering; validation |
| XSS | React escaping; no `dangerouslySetInnerHTML`; `@fastify/helmet` CSP |
| Cost / abuse | Rate limits per IP (global 300/min; 10/min on starting syncs and on every insight request, since a cache miss is a model call — changed in Phase 7 from "insight refresh" only); optional `API_KEY`; optional `GITHUB_REPO_ALLOWLIST`; range ≤ 180 days; history ≤ 365 days; insight cache |
| Running without `API_KEY` | Documented as local-only: anyone reaching the port can trigger syncs and LLM calls |
| Untrusted input | Zod on params, query, body; unknown fields rejected; body size limit |
| CORS | Same origin only: no CORS headers at all; in development Vite proxies `/api`, so no dev origin is needed either (Phase 7) |
| Supply chain | Lockfile, `npm ci`, `npm audit --audit-level=high` in CI, pinned base image, non-root container user |
| Event-loop blocking | Indexed, range-bounded queries; sync awaits I/O between pages; 100-item pages |
| Quadratic loops | First-review and feedback lookups via one grouped query → `Map`; no nested `find` over result sets |
| Upstream fragility | Timeouts, bounded retries, rate-limit-aware waits, checkpoints only on success |
| Concurrent syncs | Per-repo lock; second request gets the running job |
| Silent staleness/incompleteness | Coverage and freshness in every response; 409 for uncovered history; warnings for trailing gaps |

---

## 9. Testing, evaluation and verification

All test output and verification results are reported exactly as produced. Every test or report
is labelled by kind:

| Kind | Calls real services | Runs in CI | Command |
|---|---|---|---|
| Unit / route / client tests (**mocked**) | No — mocked `fetch`, fake LLM | Yes | `npm test` |
| LLM validator eval (**mocked**: canned model outputs) | No | Yes | `npm test` |
| Live LLM eval (**live model**) | Anthropic API | No (needs key, costs money) | `npm run eval:llm` |
| Live reconciliation (**live GitHub**) | GitHub API | No (needs token) | `npm run verify` |

### Hand-calculated fixtures

`server/test/fixtures/` holds a small synthetic dataset and a worksheet (`*.md`) that computes
every expected value step by step, written independently of the implementation. Tests assert
the implementation matches the worksheet.

### Required deterministic tests

- Window boundaries: event at `W.start` is in; at `W.end` is out; previous period adjacency;
  single-day ranges; `partial` when the range includes today.
- PR created before W and merged in W.
- Duplicate reviews (same ID twice → one row) and multiple reviews by one reviewer.
- Missing timestamps rejected and counted; negative durations excluded and counted.
- Empty datasets: every metric `null`/0 with `n = 0`, no exceptions.
- Bots and self-reviews excluded; `includeBots=true` includes bots.
- Feedback groups: reviewed / commented only / no human feedback.
- Percentiles for n = 0, 1, 2 and even/odd n.
- Sync: idempotent re-run, failure leaves checkpoints unchanged, interrupted run handling,
  foreign `Link` origin rejected, 304 handling, rate-limit responses.

### `npm run verify` (live reconciliation)

Compares our counts for a period (`includeBots=true` for comparability) with GitHub Search
`total_count`:

- `prsMerged` ↔ `repo:o/r is:pr is:merged merged:<from>T00:00:00Z..<to>T23:59:59Z`
- `prsOpened` ↔ `repo:o/r is:pr created:…`
- `issuesOpened` / `issuesClosed` ↔ `repo:o/r is:issue created:…` / `closed:…`

Known differences, printed with the report:

- **Indexing delay:** recent activity can take time to appear in search; the script warns when
  the period ends within the last 24 hours.
- **Result limits and timeouts:** search returns at most 1,000 items, and `incomplete_results`
  may be true on timeout; we use `total_count` only and report `incomplete_results`.
- **Filtering:** search includes bots and drafts unless excluded; issue search uses `is:issue`;
  we compare like with like.
- **Rate limit:** search allows 30 requests/minute authenticated; the script runs a handful of
  queries.

Usage: `npm run verify -- --repo owner/name [--from YYYY-MM-DD] [--to YYYY-MM-DD]` (default
period as in the API). It reads the database read-only and refuses a period outside the synced
coverage. Search ranges are written `from T00:00:00+00:00 .. to T23:59:59+00:00`, which equals
the half-open window because GitHub timestamps have whole seconds. A difference counts as
explained when GitHub reports `incomplete_results` or the period ended within 24 hours. Exit
codes: 0 all match or are explained, 1 unexplained mismatch, 2 usage, configuration or coverage
error.

Output is a table of ours / GitHub / difference with an explanation column and a non-zero exit
code on unexplained mismatches.

### LLM evaluation harness

`server/eval/cases.ts`: each case is a synthetic dataset built in code plus expectations; the
fact sheet is built from it by the same code the endpoint uses.

- **Mocked (CI, `server/test/insight-validate.test.ts`):** canned model outputs that must be
  rejected or capped — hallucinated fact ID, wrong `claimedValue`, digits in prose, unknown PR
  number, missing alternative explanation, wrong direction, confidence above a cap.
- **Live (`npm run eval:llm`):** cases for a clear review bottleneck, a period too quiet to
  analyse (answered by the server), sparse low-sample signals, contradictory signals (throughput
  and cycle time up while time to first review falls), and no change. Scores per case:
  schema-valid, citations valid, numeric claims valid, correct `insufficient_data` behaviour,
  confidence within the case's ceiling, causal-language count in all prose, tokens and
  latency. Results are written to `server/eval/results/` (git-ignored) with model, effort and
  versions. Numbers are quoted in docs only from an actual run.

---

## 10. Observability

Structured pino logs with request IDs; request duration and status; sync stats (stage, counts,
requests, 304s, rejected records, rate limit left, duration); LLM call stats (§7.10).
`/healthz` and `/readyz` for the Docker healthcheck. Next steps (not built): Prometheus metrics,
OpenTelemetry traces.

---

## 11. Phased plan and acceptance criteria

Each phase ends with lint, typecheck and tests green, reviewed diffs, and small conventional
commits made only after approval. Phases 0–5 deliver every mandatory requirement.

| Phase | Scope | Acceptance criteria |
|---|---|---|
| **0. Scaffold** | See §12 | See §12 |
| **1. Database** | Connection, pragmas, migration runner, schema, typed repositories, `/readyz` | Migrations apply once and are idempotent on restart; repository tests on a temp DB (upserts dedupe, review set replacement is atomic); `/readyz` 200 with DB, 503 without |
| **2. GitHub ingestion** | Client (auth, timeouts, retries, pagination origin check, rate limits, ETags), Zod response schemas, sync service with coverage and checkpoints, sync routes, API key and allowlist for sync | Mocked tests cover everything in §9 "Sync"; a live sync of fastify/fastify completes and its stats (requests, rows, duration) are recorded as measured; an immediate re-sync costs far fewer requests (measured); the `updated_at`-on-review assumption is checked live and the result written in NOTES.md |
| **3. Metrics + API** | Window math, stats, all §4 metrics, comparison, coverage/completeness rules, leaderboards, trends, routes, `npm run verify` | Hand-calculated fixture tests pass; all §9 deterministic tests pass; 400/404/409 and incomplete-coverage warnings covered by route tests; `npm run verify` run live for one period and its real output recorded |
| **4. LLM insights** | Fact sheet, sufficiency check, prompt, Claude client, validator, renderer, caps, cache, route, eval harness | Mocked validator eval passes in CI; one live call returns a validated insight; identical second call is a cache hit; 503 without key; `npm run eval:llm` run once and its real results recorded |
| **5. Packaging & docs** | Multi-stage Dockerfile (non-root), compose with volume and healthcheck, README quickstart, metric docs, limitations, security notes, NOTES.md | Fresh clone → `cp .env.example .env` → add tokens → `docker compose up` → curl examples work; CI builds the image |
| **6. Dashboard** | Repo and range picker, sync status, coverage banner, KPI cards with deltas, trend charts, leaderboards, insight panel with evidence and PR links | Works against the real API; loading, empty, error and incomplete-coverage states; no console errors |
| **7. Hardening & review** | Rate limits, helmet/CSP, `npm audit`, full re-read, dead-code removal, docs pass | §8 checklist verified item by item; everything green |

Rough budget: Day 1 = phases 0–3; Day 2 = phases 4–7.

---

## 12. Phase 0 — scaffold (detail)

**Scope**

- npm workspaces `shared` and `server` (`web` is added in Phase 6, to avoid empty scaffolding).
- Node 22 pinned via `engines` (`>=22.13.0 <23`), `.npmrc` `engine-strict=true` and `.nvmrc`;
  TypeScript 6.0 strict (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) with
  project references; ESLint (typescript-eslint `strictTypeChecked`) and Prettier; Vitest.
  TypeScript is pinned to 6.0 because typescript-eslint supports `<6.1`.
- `config.ts`: Zod-validated env for what Phase 0 uses (`NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL`,
  required `GITHUB_TOKEN`, optional `ANTHROPIC_API_KEY`, `API_KEY`). `DATABASE_PATH`,
  `ANTHROPIC_MODEL`, `ANTHROPIC_EFFORT` and `GITHUB_REPO_ALLOWLIST` are added in the phases that
  use them, so no configuration exists without code reading it.
- `buildApp()` with `/healthz`, request IDs (`x-request-id`), pino with redaction,
  problem+json error and not-found handlers, graceful shutdown on SIGTERM/SIGINT.
- Zod route schemas through a ~30-line validator compiler and type provider in
  `server/src/http/zod.ts` instead of `fastify-type-provider-zod`, which requires
  `@fastify/swagger` and `openapi-types` as peers we do not need.
- `shared` exports TypeScript sources under a `development` condition (used by `tsx` and Vitest)
  and compiled `dist` otherwise (used by `npm start` and Docker).
- `.env.example` with placeholders and comments; `.gitignore` additions (`server/eval/results/`).
- GitHub Actions: `npm ci`, lint, format check, typecheck, test, build on push and pull request;
  Node from `.nvmrc`; `permissions: contents: read`; no secrets.
- Root scripts: `dev`, `build`, `start`, `lint`, `format`, `format:check`, `typecheck`, `test`,
  `check` (lint, format check, typecheck, test, build).

**Acceptance criteria**

1. `npm ci` succeeds on Node 22 from a clean clone; installing on another major Node fails the
   `engines` check with a clear message.
2. `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` each pass; `npm run check`
   runs all four.
3. Tests (mocked, via `app.inject`) prove:
   - `GET /healthz` → 200 JSON `{ "status": "ok" }`;
   - unknown route → 404 `application/problem+json` with `code: "NOT_FOUND"` and `requestId`;
   - a thrown error → 500 problem+json with no stack trace or internal message;
   - a Zod validation failure → 400 problem+json listing the invalid fields;
   - `x-request-id` is returned, and a valid incoming one is propagated;
   - log output redacts `authorization` and the configured secrets.
4. Config tests: valid env parses; missing `GITHUB_TOKEN` fails with an error that names the
   variable and contains no secret values; missing `ANTHROPIC_API_KEY` is allowed.
5. `npm run dev` starts the server and `curl localhost:3000/healthz` returns 200 (manually checked
   and reported as observed).
6. CI workflow file passes the same commands; it is not pushed until you approve a push.
7. `git status` shows no `.env`, database, build output or PDF; diffs reviewed before each commit.

---

## 13. Remaining open items

- Confirm `claude-sonnet-5-5` with one live request and choose the effort level from an
  `npm run eval:llm` run. Deferred from Phase 4: no API key was available (see NOTES.md).
