# Engineering Pulse

Engineering Pulse syncs pull request, review and issue activity for a public GitHub repository
into SQLite. It computes deterministic workflow metrics for a date range, compares them with the
previous period of equal length, and asks Claude to write a short, evidence-backed narrative
about where the workflow is slowing down. Every number in that narrative comes from the server,
not the model.

- **Dashboard** at `http://localhost:3000`: KPIs with deltas, weekly trends, leaderboards and
  the insight narrative with its evidence.
- **API:** REST + JSON under `/api/v1`, usable with curl, HTTPie or Postman.
- **Runs as** one Node 22 process in one container, with SQLite on a volume.
- **Demo repository:** [`fastify/fastify`](https://github.com/fastify/fastify).

## Quickstart (Docker)

You need Docker with Compose v2 and a GitHub token. To create the token: GitHub → Settings →
Developer settings → Fine-grained tokens, with **Public Repositories (read-only)** and no other
permissions. An Anthropic API key is optional; without one, everything except `/insights` works.

```sh
cp .env.example .env          # then set GITHUB_TOKEN (and optionally ANTHROPIC_API_KEY, API_KEY)
docker compose up --build -d
curl -s localhost:3000/readyz
# {"status":"ready","schemaVersion":2}
```

Open <http://localhost:3000>, add `fastify/fastify` and press **Sync now** (or use the curl
steps below). The API and dashboard are published on `127.0.0.1:3000` only. The SQLite database lives in the `pulse-data`
volume, so it survives restarts; `docker compose down -v` deletes it.

### Try it

```sh
# 1. Sync about 180 days of history. Takes roughly 3 minutes and ~900 GitHub requests for
#    fastify/fastify. Add -H "Authorization: Bearer $API_KEY" if you set API_KEY.
curl -s -X POST localhost:3000/api/v1/repos/fastify/fastify/syncs \
  -H 'content-type: application/json' -d '{"historyDays":180}'
# 202 {"id":"<sync id>","status":"running",...}

# 2. Poll the sync until "status" is "succeeded".
curl -s localhost:3000/api/v1/syncs/<sync id>

# 3. Metrics for the default period (the 28 days ending yesterday, UTC) vs the 28 days before.
curl -s localhost:3000/api/v1/repos/fastify/fastify/metrics

# Any range of 1–180 days, inclusive UTC dates:
curl -s 'localhost:3000/api/v1/repos/fastify/fastify/metrics?from=2026-11-06&to=2026-12-05'

# Top authors and reviewers, weekly trend buckets, synced repositories.
curl -s 'localhost:3000/api/v1/repos/fastify/fastify/leaderboards?limit=5'
curl -s localhost:3000/api/v1/repos/fastify/fastify/trends
curl -s localhost:3000/api/v1/repos

# LLM narrative (needs ANTHROPIC_API_KEY; otherwise 503 LLM_NOT_CONFIGURED).
curl -s localhost:3000/api/v1/repos/fastify/fastify/insights
```

The next sync of the same repository is incremental: it fetches only what changed, using
conditional requests that do not count against GitHub's rate limit.

## Running without Docker

Node 22 (see `.nvmrc`):

```sh
npm ci
cp .env.example .env        # set GITHUB_TOKEN
npm run dev                 # API on http://127.0.0.1:3000, database in server/data/
npm run dev:web             # dashboard with hot reload on http://localhost:5173 (proxies /api)
npm run check               # lint, format, typecheck, tests, build
```

`npm run build` also builds the dashboard into `web/dist`; the server serves it at `/` when it
exists, so `npm run build && npm start` runs everything on port 3000.

## Dashboard

One page, read top to bottom:

- **Filters** in one row: repository, a 7/28/90-day preset or a custom range (inclusive UTC
  dates, checked against the API's rules before sending), and whether to include bots.
- **Sync status:** what the database covers and a **Sync now** button that polls the job until
  it finishes. A range the database does not cover explains why and what to do; a period that
  reaches past the last sync shows the API's incomplete-data warning.
- **KPI row:** each value with its change from the previous period of equal length. Green and
  red mean better and worse for that metric, and the arrow and sign carry the same information.
  Small samples show their `n`.
- **Trends:** weekly lines, one unit per chart; weeks with nothing to measure are gaps, not
  zeros. Weekly medians show their sample size, and weeks resting on fewer than 5 PRs are
  marked with open circles. Every chart has a **Table** view with the exact values.
- **Leaderboards:** top authors by merged PRs and top reviewers by reviews submitted.
- **Insights:** requested on demand (a cache miss is a paid model call). Observations and
  hypotheses are shown with their evidence chips, evidence strength and caps, alternative
  explanations and how to check; PR references link to GitHub.

When `API_KEY` is set, the dashboard asks for it the first time a sync or refresh needs it and
keeps it in memory only, never in storage.

## Configuration

All settings come from environment variables (`.env`). They are validated at startup; an
invalid setting stops the server with a message naming the variable, never its value.

| Variable                        | Default                                          | Purpose                                                                                         |
| ------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`                  | required                                         | Read-only token for public repositories                                                         |
| `ANTHROPIC_API_KEY`             | unset                                            | Enables `/insights`; without it that endpoint answers 503                                       |
| `ANTHROPIC_MODEL`               | `claude-sonnet-5-5`                              | Model for insights. No automatic fallback to another model                                      |
| `ANTHROPIC_EFFORT`              | `medium`                                         | `low`, `medium`, `high`, `xhigh` or `max`                                                       |
| `API_KEY`                       | unset                                            | When set, starting a sync and `insights?refresh=true` require `Authorization: Bearer <API_KEY>` |
| `GITHUB_REPO_ALLOWLIST`         | unset                                            | Comma-separated `owner/repo` names that may be synced                                           |
| `LOG_LEVEL`                     | `info`                                           | pino level                                                                                      |
| `HOST`, `PORT`, `DATABASE_PATH` | `127.0.0.1`, `3000`, `data/engineering-pulse.db` | Set by `compose.yaml` inside the container                                                      |

## API

| Endpoint                                                 | Purpose                                                                                                                                                         |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/repos/{owner}/{repo}/syncs`                | Start a sync. Body `{"historyDays": 1..365}` (default 180). Returns 202 and the job; a sync already running for the repository is returned instead of a new one |
| `GET /api/v1/syncs/{id}`                                 | Sync status, stage, counts, error                                                                                                                               |
| `GET /api/v1/repos`                                      | Synced repositories with their coverage                                                                                                                         |
| `GET /api/v1/repos/{owner}/{repo}/metrics`               | All metrics, current vs previous period                                                                                                                         |
| `GET /api/v1/repos/{owner}/{repo}/leaderboards?limit=10` | Top authors and reviewers (`limit` 1–50)                                                                                                                        |
| `GET /api/v1/repos/{owner}/{repo}/trends`                | 7-day buckets for charts                                                                                                                                        |
| `GET /api/v1/repos/{owner}/{repo}/insights`              | LLM narrative with observations, hypotheses and evidence; `refresh=true` bypasses the cache                                                                     |
| `GET /healthz`, `GET /readyz`                            | Liveness; readiness (database reachable and migrated)                                                                                                           |

**Query parameters** for the analytics endpoints: `from` and `to` (`YYYY-MM-DD`, UTC, both
inclusive, 1–180 days, `to` not after today) and `includeBots` (default `false`). The default
period is the 28 days ending yesterday, so it consists of complete days.

**Every analytics response** carries `meta`: the period and the previous period, how many bot
records were excluded, and the coverage of the synced data. When the period reaches past the
last successful sync, `coverage.complete` is `false` and `warnings` says why.

**Errors** are RFC 9457 `application/problem+json` with a stable `code`:

| Status | Codes                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR` (malformed input), `INVALID_RANGE` (range rules)                                           |
| 401    | `UNAUTHORIZED` (missing or wrong API key)                                                                     |
| 403    | `REPO_NOT_ALLOWED`, `REPO_NOT_PUBLIC`                                                                         |
| 404    | `REPO_NOT_SYNCED`, `REPO_NOT_FOUND`, `SYNC_NOT_FOUND`, `NOT_FOUND`                                            |
| 409    | `RANGE_NOT_SYNCED`: the period, or the previous period it is compared with, starts before the synced history  |
| 429    | `RATE_LIMITED` (with `Retry-After`)                                                                           |
| 502    | `LLM_OUTPUT_INVALID`, `LLM_REFUSED`, `UPSTREAM_ERROR`, `UPSTREAM_AUTH_FAILED`                                 |
| 503    | `LLM_NOT_CONFIGURED`, `LLM_UNAVAILABLE`, `UPSTREAM_RATE_LIMITED` (with `Retry-After` when known), `NOT_READY` |
| 504    | `LLM_TIMEOUT`, `UPSTREAM_TIMEOUT`                                                                             |

The full contracts are Zod schemas in [`shared/src/`](shared/src/). [PLAN.md](PLAN.md) §3 and §4
describe them in detail.

## What the metrics mean

Periods are UTC, half-open, `[from 00:00, to + 1 day 00:00)`, compared with the previous period
of the same length. Durations are in hours. Percentiles use linear interpolation (type 7), and
every statistic reports its sample size `n`. A statistic with no data is `null`, never 0, and a
comparison is flagged `lowSample` when either side has fewer than 5 values.

| Metric                                                   | Definition                                                                         | Why it matters                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------ |
| PRs opened / merged / closed unmerged                    | PRs created, merged, or closed without merging in the period                       | Demand, throughput, abandoned work                     |
| Cycle time (p50/p75/p90)                                 | Created → merged, for PRs merged in the period                                     | End-to-end lead time                                   |
| Merged by feedback                                       | Merged PRs split into: reviewed before merge, commented on only, no human feedback | Separates "not formally reviewed" from "nobody looked" |
| Time to first review (p50/p90)                           | Created → first human review, for reviewed merged PRs                              | Time spent waiting for a reviewer                      |
| Review to merge (p50/p90)                                | First review → merged                                                              | Rework, approval and merge latency                     |
| Changes-requested rate                                   | Share of reviewed merged PRs with a "changes requested" review                     | Rework signal                                          |
| PR size and cycle time by size                           | Lines added + deleted; median cycle time per size bucket (XS ≤10 … XL >1000)       | Tests whether large PRs are the slow ones              |
| Open backlog, older than 7 days                          | PRs open at the end of the period                                                  | Work in progress, stale work                           |
| Awaiting first review (count, median age)                | Open PRs with no human review yet                                                  | The unreviewed queue                                   |
| Reviews submitted, PRs reviewed, active reviewers        | Human reviews by someone other than the author                                     | Review capacity                                        |
| Top / top-2 reviewer share                               | Share of reviews by the busiest one or two reviewers                               | Concentration on a few people                          |
| Issues opened / closed, net flow, time to close, backlog | The same ideas for issues (pull requests excluded)                                 | Incoming vs resolved work                              |

Some notes on these definitions:

- Review timing uses only merged PRs, because open PRs have not finished waiting. The wait of
  open PRs is shown separately as "awaiting first review".
- A PR created before the period but merged in it counts in that period, with its full cycle time.
- Bots are excluded by default (`includeBots=true` includes them). Waiting for review always
  means waiting for a human.
- Records with missing timestamps are rejected at sync time and counted. Negative durations are
  excluded and counted, never clamped to zero.

## How insights work

1. **Fact sheet.** The server builds a fact sheet from the computed metrics: about 135 labelled
   numbers, plus up to nine notable PRs by number. PR titles, descriptions, comments and logins
   are never sent to the model or stored.
2. **Placeholders, not numbers.** Claude must write numbers and PR references only as
   placeholders, such as `{{fact:pr.cycleTimeHours.p50.current}}` or `{{pr:1234}}`.
3. **Validation.** The server checks every answer before using it:
   - every cited fact exists in the sheet;
   - every claimed value equals the fact's value;
   - every stated direction (increased, decreased, flat) matches the data;
   - every PR is one the sheet listed;
   - no digit appears in the prose;
   - every hypothesis has supporting evidence and at least one alternative explanation.

   A failed answer is retried once, with the errors listed; a second failure is a 502. The
   server then fills in the placeholders from its own values.

4. **Confidence.** Confidence is a heuristic rating of evidence strength, not a probability. The
   server caps it on small samples, on a single supporting fact, on contradicting evidence, and
   on incomplete coverage.
5. **Too little data.** Periods with fewer than five merged PRs and fewer than five reviews get
   `insufficient_data` without a model call.
6. **Caching.** Validated insights are cached per fact snapshot, model, effort and prompt and
   schema version, so a repeated request is free.

**Verification status:** the pipeline is covered by mocked tests. It has not yet been run
against the live model; see [NOTES.md](NOTES.md).

## Limitations

GitHub's REST API describes current state, not history. Because of that:

- Reopened issues and PRs count at their latest close.
- Draft time counts as waiting time, since only the current draft flag is available.
- PR size is the final diff.
- Renamed users appear under their current login and deleted users as `ghost`.
- Deleted comments and reviews cannot be counted.
- Bot detection relies on GitHub marking accounts as bots.

The service has some design limits too:

- Metrics compare two periods and say nothing about statistical significance. Use `n` and
  `lowSample` to judge them.
- Insights describe correlations and offer hypotheses, never established causes.
- The dashboard has no automated browser tests; it was checked with a scripted headless-Chrome run
  (see NOTES.md, Phase 6).
- One process and one SQLite file: suitable for a team-sized deployment, not for many
  repositories with heavy concurrent use.

## Security notes

- **Secrets:** tokens and keys come only from the environment. `.env` is git-ignored and kept
  out of the Docker build context. Log lines redact credentials, and errors never echo them.
- **Running without `API_KEY`:** this is for local use only, because anyone who can reach the
  port can then start syncs (spending your GitHub rate limit) and insight refreshes (spending
  your Anthropic budget). Compose publishes the port on localhost for that reason. Set `API_KEY`
  and, if needed, `GITHUB_REPO_ALLOWLIST` before exposing the service.
- **Outbound requests:** they go only to `api.github.com` and the Anthropic API. Owner and repo
  names are validated. Pagination links to any other origin are rejected, and private
  repositories are refused.
- **Container:** runs as a non-root user on a read-only root filesystem, with all capabilities
  dropped and `no-new-privileges` set. Only `/data` is writable.
- **Database:** all SQL uses prepared statements.
- **Rate limits** per client IP and minute: 300 requests in general, and 10 for starting syncs
  and for insights (a cache miss is a model call). Health checks are never limited. Over the
  limit the answer is 429 `RATE_LIMITED` with `Retry-After`. Counters live in memory and reset on
  restart. The client IP is the TCP peer: behind a reverse proxy, all clients share the proxy's
  budget unless Fastify's `trustProxy` is configured for it.
- **Browser:** a Content Security Policy allows only same-origin scripts, styles, images and
  requests, with no inline code, and forbids framing. Helmet's other headers (`nosniff`,
  `no-referrer`, same-origin opener and resource policies) are on. HSTS is off because the
  service speaks plain HTTP; TLS belongs to a proxy in front of it. The API sends no CORS
  headers, so other origins cannot read it from a browser.
- **Dependencies:** `npm audit --audit-level=high` runs in CI, and the base image is pinned by
  digest.

## Testing and verification

| Command                                    | Kind        | What it shows                                                                                                                                                                                                             |
| ------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                 | mocked      | Metric logic against a hand-calculated worksheet, sync against a fake GitHub, the API, the insight validator and pipeline against a scripted model, the dashboard's range, delta and PR-link helpers. CI runs only these. |
| `npm run verify -- --repo fastify/fastify` | live GitHub | Reconciles our counts for a period with GitHub Search                                                                                                                                                                     |
| `npm run eval:llm`                         | live model  | Runs synthetic cases through the insight pipeline and scores validity, grounding, confidence and causal language. Costs a few model calls.                                                                                |

CI also builds the Docker image and smoke-tests it.

## Project layout

```
shared/src/        Zod schemas: the public API contract
server/src/
  github/          REST client (timeouts, retries, ETags, rate limits) and sync service
  db/              SQLite connection, migrations, stores
  metrics/         Pure metric functions
  insights/        Fact sheet, prompt, Claude client, validator, renderer, caps, cache
  routes/, http/   Fastify routes, errors, auth
server/test/       Mocked tests and fixtures
server/eval/       Live LLM eval cases and scoring
server/scripts/    npm run verify
web/src/           Dashboard: React + Vite + Tailwind + Recharts, served from web/dist
```

[PLAN.md](PLAN.md) has the design and its trade-offs. [NOTES.md](NOTES.md) has the architecture
tour, verification results, what comes next, and how AI was used.
