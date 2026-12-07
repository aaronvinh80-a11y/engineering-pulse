# Engineering notes

The architecture, what comes next, how AI was used, and a log of each phase's verification.
Every number here comes from a run that actually happened, and each section says how it was
produced: **mocked** (automated tests, no real APIs), **live GitHub** or **live model**.

## How to run

See the [README quickstart](README.md#quickstart-docker): `cp .env.example .env`, set
`GITHUB_TOKEN`, run `docker compose up --build -d`, then open <http://localhost:3000> or follow
the curl examples. Without Docker: `npm ci && npm run dev` (API) and `npm run dev:web`
(dashboard on port 5173). `npm run check` runs lint, format, typecheck, tests and build.

## Architecture tour

**Sync.** The service separates ingestion from analysis. `POST /syncs` starts an in-process
sync job that pages through GitHub's REST API for pull requests, reviews, the comments it needs,
PR sizes and issues. It uses timeouts, bounded retries, rate-limit-aware waits and ETag
conditional requests. Every response is validated with Zod, and the rows are written to SQLite
as idempotent upserts keyed by GitHub IDs. The repository's coverage (`history_start`,
`complete_through`) advances only after every stage has been stored, so a failed or interrupted
sync never makes missing data look complete.

**Analytics.** Analytics endpoints never call GitHub. They load the rows for the period and the
previous period from SQLite and run pure metric functions over them, with half-open UTC windows,
type-7 percentiles, `n` on every statistic and `null` for empty samples. A period that is not
covered gets a 409, and one that reaches past the last sync is flagged incomplete.

**Insights.** The insight endpoint never lets the model compute or type a number. It builds a
fact sheet of those server-computed values, with no PR text or logins. Claude answers in a
versioned JSON schema and may refer to numbers and PRs only through placeholders. The server
validates every citation, claimed value and direction, retries once on failure, caps the
confidence by deterministic rules, renders the placeholders from its own values, and caches only
validated output. Contracts are shared Zod schemas in `shared/`; the whole thing is one Fastify
process with one SQLite file. [PLAN.md](PLAN.md) explains each choice and its trade-offs.

## What comes next with another day

- **Live model verification.** Run one live insight and `npm run eval:llm`, review the
  hypotheses by hand, and choose the effort level from the results. This did not happen in
  Phase 4 because no API key was available.
- **Check the model timeout against real latency.** Each model request has a 60 s timeout, with
  adaptive thinking at medium effort and up to 16,000 output tokens. A long answer could exceed
  it and return 504 `LLM_TIMEOUT`, and a validation retry adds a second call. Measure the
  latency in the live run, then raise the timeout or stream the response if needed.
- **Shared rate-limit store** (or a proxy-aware key) if the service ever runs behind a load
  balancer or as more than one process.
- **Browser tests for the dashboard** (Playwright against a seeded database), in place of the
  scripted headless-Chrome check in Phase 6.
- **Scheduled incremental syncs**, so data stays fresh without someone calling `POST /syncs`.
- **Fewer GitHub requests** for large backfills via the GraphQL API: one query can return PRs
  with their reviews and sizes.
- **Uncertainty on the comparisons.** Bootstrap confidence intervals for the medians, so a change
  can be judged against noise and not only by `lowSample`.
- **Calibrated confidence.** Tune the confidence caps and the 5 % "flat" threshold against
  labelled eval cases, instead of the current judgement calls.

## How AI was used

The project was built with Claude Code as a pair programmer, working under the rules in
[CLAUDE.md](CLAUDE.md).

- **What I set:** the stack, the scope constraints and the Git workflow rules, given to Claude
  up front. Claude drafted [PLAN.md](PLAN.md) from the assessment brief. Before approving it, I
  made the decisions on the demo repository, the model, no automatic model fallback, the
  optional API key and the single-process design. I also asked for specific revisions, such as
  catching new reviews on pull requests that were already synced.
- **How the work ran:** Claude wrote the code, tests and docs phase by phase. Each phase ended
  with lint, typecheck, tests and build, a report of verification results and limitations, and
  a list of proposed commits. No commit or push happened without my explicit approval.
- **Verification:** live checks ran against real GitHub and were recorded with their actual
  output. The dashboard was checked with a scripted headless-Chrome run against real data.
  Numbers in these notes come only from runs that happened. The live model checks are marked as
  not run: I had no Anthropic API key, so the insight pipeline is verified only by mocked tests
  against a scripted model.

Review and tests caught real mistakes along the way. Examples:

- A type predicate on `inWindow` narrowed values wrongly.
- Comments were skipped for PRs reviewed only after merging (fixed in `f7171a6`).
- Two kinds of fact shared one label, and a hand-counted test expectation was wrong.
- A test caught a 500 error on the dashboard route, from a callback in the static-file plugin
  being called the wrong way.
- A test caught the server hanging at startup after rate limiting moved route registration into
  a plugin.
- The browser check found a missing favicon.

At runtime the product itself uses Claude only to interpret numbers the server has already
computed and validated.

## Phase 2: live sync of fastify/fastify (live GitHub)

Run on 2026-12-06 against `https://api.github.com` with a fine-grained token (public
repositories, read-only), using a fresh SQLite file and `historyDays: 180`
(history floor `2026-06-09T00:00:00.000Z`). Figures are taken from `GET /api/v1/syncs/{id}` and
from read-only queries on the resulting database.

### Cost: backfill and immediate re-sync

|                                | Backfill   | Re-sync (started 5 s after the backfill finished) |
| ------------------------------ | ---------- | ------------------------------------------------- |
| Mode                           | `backfill` | `incremental`                                     |
| Duration                       | 158.0 s    | 34.4 s                                            |
| HTTP requests                  | 883        | 169                                               |
| `304 Not Modified`             | 0          | 161                                               |
| Requests not answered with 304 | 883        | 8                                                 |
| PR rows written¹               | 738        | 151                                               |
| Issue rows written¹            | 337        | 65                                                |
| Review sets fetched            | 588        | 0 (all 304)                                       |
| PR sizes fetched               | 269        | 0                                                 |
| Comment sets fetched           | 5          | 0                                                 |
| Rejected records               | 0          | 0                                                 |
| Missing upstream (404)         | 0          | 0                                                 |
| `x-ratelimit-remaining` at end | 4116       | 4108                                              |

¹ Rows written per listing, so a PR found by both the "changed since" listing and the "all open"
listing is counted twice. The database holds 588 distinct PRs.

- The re-sync cost 169 requests, 19% of the backfill, and only 8 of them were not `304`. The
  other 161 were review re-checks for open PRs and PRs closed in the last 7 days, and all of
  them came back `304`.
- The primary rate-limit budget fell by 8 during the re-sync, matching the 8 non-304 responses.
  This supports GitHub's documented rule that conditional requests answered with `304` do not
  count against the primary limit. As a result, the open/recently-closed safety net in
  `PLAN.md` §5 costs almost nothing in rate limit, though it still costs latency (34 s).
- The backfill used about 18% of the hourly authenticated budget of 5,000, assuming the token's
  budget was otherwise unused.

### Resulting data

| Table         | Rows                                                          |
| ------------- | ------------------------------------------------------------- |
| pull_requests | 588 (269 merged, 150 open)                                    |
| pr_reviews    | 1,485 across 455 PRs                                          |
| pr_comments   | 6 (on the 5 merged PRs with no qualifying review)             |
| issues        | 294 (272 updated since the floor, plus long-idle open issues) |

Coverage after the re-sync: `history_start = 2026-06-09T00:00:00.000Z`,
`complete_through = 2026-12-06T10:29:26.035Z` (the re-sync's start time).

### Independent reconciliation against GitHub Search (live GitHub)

Each count was checked with one `GET /search/issues` query. All of them matched exactly, and
GitHub reported `incomplete_results: false` for each.

| Query (`repo:fastify/fastify …`)       | Search | Database |
| -------------------------------------- | ------ | -------- |
| `is:pr updated:>=2026-06-09`           | 588    | 588      |
| `is:pr is:open`                        | 150    | 150      |
| `is:pr updated:2026-07-03..2026-07-31` | 16     | 16       |
| `is:pr updated:2026-06-09..2026-07-02` | 0      | 0        |
| `is:issue updated:>=2026-06-09`        | 272    | 272      |
| `is:issue is:open`                     | 65     | 65       |

The empty June window looked like a listing bug at first. The oldest stored PR `updated_at` is
2026-07-03, even though 51 stored PRs were created between June 9 and July 2. Search confirms
that GitHub has no fastify PR whose current `updated_at` falls in that window: every PR active
then was touched again later. PR `updated_at` values also cluster on the first day of each month
(59 PRs on 2026-11-01, 54 on 2026-12-01), which looks like scheduled bot activity on open PRs.
This is a reminder that `updated_at` is a "last touched" value, not an activity history. Metrics
must not read it as such (see `PLAN.md` §4, "Historical limitations").

### Does a submitted review update the PR's `updated_at`?

The review-refresh rule in `PLAN.md` §5 assumes that it does. I checked this against the 455
synced PRs that have at least one submitted review:

- **No PR has a review submitted after its `updated_at`: 0 of 455.** If reviews did not bump
  `updated_at`, PRs whose last activity was a review would show a review newer than
  `updated_at`. None do.
- On 43 of 455 PRs (110 within 60 s), `updated_at` lies within 5 s of the latest review. On
  these PRs the review was the last activity, and `updated_at` moved to it.

Conclusion: the data is consistent with the assumption and shows no counter-example. It is an
observation of one repository at one moment, not a proof. GitHub does not document this behavior,
so the safety net stays: reviews are always re-checked for open PRs and for PRs closed in the
last 7 days. The measurements above show it is close to free.

### Other observations

- The server log for both runs contains no `warn` or `error` entries and no token value. I
  checked for the `github_pat_` prefix.
- No record failed schema validation (0 rejected) and no per-PR resource returned 404.

## Phase 3: metrics, analytics API and `npm run verify`

### Hand-calculated fixture (mocked)

`server/test/fixtures/metrics-worksheet.md` works out every metric by hand for a 12-PR, 7-issue
dataset. The dataset covers the window boundaries, a PR merged exactly at the window end, a
self-review, a post-merge review, a review timestamped before the PR was created (a negative
duration), an unknown size, bots and size-bucket boundaries. `metrics.test.ts` asserts the pure
functions reproduce every value, and `analytics-routes.test.ts` checks a selection end to end
through SQLite and HTTP. The implementation matched the worksheet on the first run.

### Live reconciliation (live GitHub)

Run on 2026-12-06 against the database from the Phase 2 sync, after a further incremental sync
(170 requests, 161 of them `304`; coverage through `2026-12-06T11:20:14.982Z`). Counts include
bots; GitHub figures are Search `total_count`.

`npm run verify -- --repo fastify/fastify` (default period 2026-11-08..2026-12-05), exit 0:

```
metric        ours  github  diff  status  note
prsOpened     82    82      0     match
prsMerged     30    30      0     match
issuesOpened  11    11      0     match
issuesClosed  6     6       0     match
```

`npm run verify -- --repo fastify/fastify --from 2026-09-01 --to 2026-09-30`, exit 0:

```
metric        ours  github  diff  status  note
prsOpened     50    50      0     match
prsMerged     24    24      0     match
issuesOpened  8     8       0     match
issuesClosed  8     8       0     match
```

A period starting before the synced history (2026-05) is refused with exit code 2 and a message
naming the coverage.

### Analytics API on live data (live GitHub)

`GET /metrics` for the default period answered in 5 ms (curl `time_total`, local). With bots
excluded: 74 PRs opened, 22 merged (all 22 reviewed before merging), 149 open at the period end,
56 of them awaiting a first review; `excludedBotRecords` 20. The verify run's 82 opened and 30
merged include bots, so the two sets of figures are consistent. Error paths behaved as specified
on the live database: 409 for a period whose previous period starts before the history, 404 for
an unsynced repository, 400 for a future `to`, and `complete: false` with a warning for a period
that includes today.

### Comments for PRs reviewed only after merging

The sync used to skip comment fetching for any merged PR with a qualifying review, including one
whose only review came after the merge. Such a PR would then have been classified as "no human
feedback" even if people had commented before the merge. It now fetches comments unless there is
a qualifying review before the merge. On the live fastify data this affects 0 PRs (no merged PR
has only post-merge reviews), so the fix is covered by a mocked store test rather than by an
observed difference.

## Phase 4: LLM insights

### Mocked tests (mocked)

67 tests in five files cover the insight pipeline without calling any API:

- `insight-validate.test.ts` is the mocked validator eval. A correct canned answer passes. Fifteen
  broken variants are each rejected with the expected code: a hallucinated fact id, a wrong
  `claimedValue`, digits (including a non-ASCII digit), an unknown PR, a malformed placeholder, a
  missing alternative or supporting fact, the wrong direction, a score out of range, and a missing
  `insufficient_data` reason.
- `insight-units.test.ts` covers each confidence cap, the rendering of each unit, the fact sheet
  (no logins, unique ids, null values left out) and the canonical cache key.
- `insight-generate.test.ts` covers the retry. The assistant turn is passed back unchanged with
  its thinking block, a second failure gives `LLM_OUTPUT_INVALID`, and provider errors are not
  retried. It also runs the real SDK client against a fake `fetch`. The request carries
  `output_config.effort`, the JSON-schema format and the cached system prompt, and has no
  `temperature`. A refusal maps to `LLM_REFUSED`, and a 429 to `LLM_UNAVAILABLE` with
  `Retry-After`.
- `insight-routes.test.ts` covers the endpoint:
  - 503 without a key, and the coverage rules of the metric endpoints.
  - `insufficient_data` without a model call.
  - The identical second request is a cache hit, with no second model call and one row.
  - Concurrent identical requests share one call.
  - A refresh needs the API key.
  - Error mapping to 502, 503 and 504, and nothing is cached on failure.
  - The logs hold tokens and validation codes, but no prompt, output or key.
- `eval-score.test.ts` covers scoring of eval runs.

### Re-sync of fastify/fastify (live GitHub)

The system cleared the scratch directory that held the Phase 2–3 database, so fastify/fastify
was synced again, this time into the git-ignored `data/engineering-pulse.db`. The backfill
(`historyDays: 180`, history from 2026-06-09) succeeded with these figures:

- 886 requests in 158 s, `rateLimitRemaining` 4113 afterwards.
- 741 PRs, 337 issues, 590 review sets, 5 comment sets and 270 sizes.
- 0 rejected records.

This matches Phase 2's 883 requests in 158 s.

Metrics for 2026-11-06 to 2026-12-05 against 2026-10-07 to 2026-11-05, bots excluded
(`excludedBotRecords` 23). Coverage is complete with no warnings. These are the values the live
insight check will be judged against:

| Metric                             | Current      | Previous      | Change            |
| ---------------------------------- | ------------ | ------------- | ----------------- |
| PRs opened                         | 86           | 75            | +14.7 %           |
| PRs merged                         | 25           | 35            | −28.6 %           |
| Cycle time p50 / p90 (h)           | 22.2 / 813.1 | 68.8 / 1429.1 | −67.7 % / −43.1 % |
| Time to first review p50 / p90 (h) | 7.8 / 183.5  | 8.2 / 106.4   | −5.5 % / +72.5 %  |
| Review to merge p50 (h)            | 10.9         | 41.6          | −73.9 %           |
| Merged PRs reviewed before merge   | 25 of 25     | 35 of 35      | —                 |
| Reviews submitted                  | 115          | 167           | −31.1 %           |
| Active reviewers                   | 13           | 13            | 0 %               |
| Top reviewer share                 | 27.8 %       | 30.5 %        | −2.7 pp           |
| Open PR backlog                    | 149          | 115           | +29.6 %           |
| Awaiting first review              | 56           | 37            | +51.4 %           |
| Issues opened / closed             | 12 / 6       | 10 / 8        | +20 % / −25 %     |

### Without an Anthropic key (live server, no model)

The built server, run against the re-synced fastify database with `ANTHROPIC_API_KEY` empty,
answered `GET /insights` for that range with 503 `application/problem+json`, code
`LLM_NOT_CONFIGURED`. `GET /metrics` on the same server answered 200. No model request was made.

### Live model (live model): not run

Skipped by decision: no Anthropic API key was available for this phase. None of the following
has been done:

- No live Anthropic request has been made, so whether `claude-sonnet-5-5` is accessible with
  this request shape (structured output, explicit effort, system-prompt cache control) has not
  been confirmed.
- No real insight has been generated, so the narrative, hypotheses, confidence and grounding
  have not been reviewed qualitatively.
- The cache hit has not been observed live; the mocked route test covers it.
- `npm run eval:llm` has not been run, so there are no eval scores, token counts, latencies or
  costs to report.

Prepared for when a key is available: a request guard (git-ignored `tmp/guard/`) that counts
and caps `POST /v1/messages` across processes, and the metric values above to check the insight
against. A known open question is that the system prompt (about 2.6k characters) may be below
the minimum length for prompt caching; the live response's cache token counts will show it.

### Phase 4 acceptance criteria

| Criterion                                                 | Status                                                    |
| --------------------------------------------------------- | --------------------------------------------------------- |
| Mocked validator eval passes in CI                        | Pass (mocked)                                             |
| One live call returns a validated insight                 | Not run (no API key)                                      |
| Identical second call is a cache hit                      | Not run live (no API key); covered by a mocked route test |
| 503 without key                                           | Pass (live server, no model)                              |
| `npm run eval:llm` run once and its real results recorded | Not run (no API key)                                      |

## Phase 5: packaging and docs

### Fresh-clone Docker run (live GitHub)

These checks used a copy of only the files git ships (tracked and new, non-ignored: no
`node_modules`, `dist`, database or `.env`), with `.env` then copied in, as a fresh clone would
have it. They ran on Docker 28.3.2 (Docker Desktop, linux/arm64).

- **Build.** `docker build` completed in 1 min 30 s from an empty cache. The image is 455 MB:
  the Node 22 slim base plus 86 MB of production `node_modules`. It contains no dev tools, and
  better-sqlite3 loads (SQLite 3.54.1).
- **Start.** `docker compose up -d` reported the container healthy within 2 s. Both migrations
  applied on the read-only root filesystem, with the database on the `pulse-data` volume.
- **README examples.** Every curl example ran as written:
  - `readyz` returned `{"status":"ready","schemaVersion":2}`.
  - The sync of fastify/fastify (`historyDays: 180`) succeeded in 158 s with 886 GitHub
    requests: 741 PRs, 337 issues, 0 rejected records.
  - `metrics` (default period and an explicit range), `leaderboards`, `trends` and `repos`
    answered 200 in 2–19 ms.
  - `insights` answered 503 `LLM_NOT_CONFIGURED`, since no Anthropic key was set.
- **Same numbers as outside the container.** For 2026-11-06 to 2026-12-05 the container
  reported 25 vs 35 PRs merged, cycle time p50 22.2 h, 56 vs 37 PRs awaiting a first review and
  115 vs 167 reviews. These equal the figures from the earlier sync on the host (Phase 4 notes).
- **Container behaviour:**
  - The app runs as uid 1000. `/app` is read-only and `/data` is writable.
  - `docker compose stop` sent SIGTERM, the app logged a graceful shutdown, and it stopped
    within a second.
  - After `docker compose start`, the synced repository and its coverage were still there.
- **No leaked token.** The GitHub token appeared 0 times in the container logs and 0 times in
  `docker image inspect`. The check counted matches without printing the token.

### CI image job (mocked)

`scripts/docker-smoke.sh` starts the image with a placeholder token, read-only, with no
capabilities, and waits for `healthy`. It then checks `healthz`, `readyz`, an empty `repos`
list, 404 `REPO_NOT_SYNCED`, 503 `LLM_NOT_CONFIGURED`, 400 `VALIDATION_ERROR` and a non-root
uid. It makes no real GitHub or Anthropic calls.

It passed locally on the arm64 image and on a `--platform linux/amd64` build, the platform of
GitHub's runners. It then passed on GitHub Actions in the first CI run after the push (see Phase 7).

### Phase 5 acceptance criteria

| Criterion                                                                                    | Status                                                                                 |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Fresh clone → `cp .env.example .env` → add tokens → `docker compose up` → curl examples work | Pass, on a clean copy of the repository files (live GitHub)                            |
| CI builds the image                                                                          | Pass: built and smoke-tested on GitHub Actions (amd64), and locally on arm64 and amd64 |

## Phase 6: dashboard

### Mocked tests (mocked)

- 17 tests for the dashboard helpers: preset and custom ranges (UTC "yesterday", month
  boundaries, the 180-day limit), the delta tone for metrics where up or down is better, `null`
  shown as "—", and PR-link parsing (markup stays plain text).
- 3 server tests for static serving: `index.html` with `no-cache`, hashed assets as immutable,
  unknown paths (including `/api/v1/...` and `..` traversal) still answered as problem+json 404,
  and nothing served when the dashboard is not built.

### Dashboard against the real API (live GitHub)

The built dashboard was served by the server on the synced fastify/fastify database and driven
with a script in headless Chrome (puppeteer-core, kept outside the repository), in light and
dark mode, at 1280 × 900.

| State                 | How it was produced                                       | Result                                                                                            |
| --------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Loaded                | Default 28-day period                                     | 8 KPIs, 3 trend charts, both leaderboards; values match `GET /metrics` for the same range         |
| Loading (first)       | Analytics requests delayed by 3 s                         | "Loading metrics…" below the filters                                                              |
| Loading (refresh)     | Preset changed while requests were delayed                | Previous values stay visible; 5 cards dimmed and marked `aria-busy`                               |
| Empty                 | Fresh container, empty database                           | "Get started" with the add-repository form                                                        |
| Repository not synced | Added `nodejs/node`                                       | "Not synced yet" and a note pointing to Sync now                                                  |
| Range not synced      | 2026-01-01 to 2026-01-28                                  | 409 explained: history starts 2026-06-09; choose a later period or sync more                      |
| Invalid range         | From after to                                             | Apply disabled, reason shown; no request sent                                                     |
| Incomplete coverage   | Period ending today, and the default period before a sync | The API's warning banner: data complete through the last sync                                     |
| Sync from the UI      | Sync now                                                  | Polled to success in 39 s (incremental: 169 requests, 161 not modified); the warning then cleared |
| Insights, no key      | Generate insight                                          | Info note: insights not configured (503 `LLM_NOT_CONFIGURED`); no model call                      |
| Chart details         | Hover; Table                                              | Crosshair tooltip with the week and both values; table with one row per week and series           |

**Console.** No page errors, no React warnings and no failed requests. The first run found a
404 for `/favicon.ico`, fixed by adding an icon. Chrome still logs "Failed to load resource" for
each intended non-2xx API answer (404, 409, 503 in the states above). That line comes from the
browser's network log, not from the app, and the app shows each of those answers as a message.

**Two values that looked wrong but are right.** Median time to first review and median review to
merge both read 10.9 h for 2026-11-09 to 2026-12-06. The API returns 10.9 for both (their p90s
are 196.7 h and 68.3 h). One week's median cycle time is about 780 h, from a few long-open PRs
merged that week; the Table view shows the exact values.

**Bundle.** 752 kB of JavaScript (221 kB gzipped, mostly Recharts) and 13 kB of CSS, all in one
file; there is only one page.

### Docker (mocked)

The image now builds the dashboard in the build stage and copies `web/dist` into the runtime
stage; the web workspace has only dev dependencies, so production `node_modules` are unchanged.
`scripts/docker-smoke.sh` also checks that `/` serves the page. The build and smoke test passed
locally (linux/arm64).

### Phase 6 acceptance criteria

| Criterion                                            | Status                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Works against the real API                           | Pass (live GitHub data; insights only in their not-configured state, as no key was set) |
| Loading, empty, error and incomplete-coverage states | Pass                                                                                    |
| No console errors                                    | Pass for app errors; the browser's own network log lines for intended 4xx/5xx remain    |

## Phase 7: hardening and review

### What changed

- **Rate limits** (`@fastify/rate-limit`): 300 requests per minute per IP, 10 for starting syncs
  and for insights, none for `/healthz` and `/readyz`; 429 `RATE_LIMITED` as problem+json with
  `Retry-After`. Insights are limited as a whole, not only `refresh=true` as PLAN.md first said,
  because a cache miss also costs a model call; PLAN.md §8 is updated.
- **Security headers** (`@fastify/helmet`): an explicit same-origin CSP with no inline code and
  `frame-ancestors 'none'`, plus helmet's defaults except HSTS and `upgrade-insecure-requests`,
  which would break plain-HTTP use.
- **Supply chain:** `npm audit --audit-level=high` in CI; the base image pinned by digest.
- **Dead code:** a scan of every export and dependency found one unused function in the
  dashboard (`formatPercent`), now removed. Exports used only by tests are test seams; the
  inferred types in `shared/` are the public contract. Every dependency is imported, is a type
  package, or is a peer dependency (`react-is` for Recharts).

### §8 checklist, item by item

| Risk                            | Verified by                                                                                                                                                                   | Result |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Token leakage                   | Config errors and redaction tests (mocked); Phase 5 count of the token in container logs and image metadata (0); `.env` ignored by git and Docker                             | Pass   |
| SSRF                            | Fixed GitHub origin, URL-encoded path segments and origin-checked `Link` URLs, with client tests (mocked)                                                                     | Pass   |
| SQL injection                   | Every query is a prepared statement; the one interpolated query string inserts a constant column list                                                                         | Pass   |
| Prompt injection                | The fact sheet holds no GitHub text or logins; schema-constrained output, placeholder rendering and validation (Phase 4 tests, mocked)                                        | Pass   |
| XSS                             | No `dangerouslySetInnerHTML` or `innerHTML`; PR links built as elements (test keeps markup as text); CSP checked in headless Chrome with no violations (live GitHub data)     | Pass   |
| Cost / abuse                    | Rate-limit tests (mocked): 429 with `Retry-After` on insights and syncs, global limit, health checks exempt; API key, allowlist, range and history limits from earlier phases | Pass   |
| Running without `API_KEY`       | README security notes; Compose publishes on localhost only                                                                                                                    | Pass   |
| Untrusted input                 | Zod on params, query and body with unknown fields rejected; 64 KiB body limit (route tests, mocked)                                                                           | Pass   |
| CORS                            | Test: no `Access-Control-Allow-Origin` for a foreign `Origin` (mocked)                                                                                                        | Pass   |
| Supply chain                    | `npm audit`: 0 vulnerabilities (all and production-only); lockfile with `npm ci`; base image pinned by digest; non-root user                                                  | Pass   |
| Event-loop blocking             | Indexed, range-bounded queries; sync awaits I/O between pages                                                                                                                 | Pass   |
| Quadratic loops                 | Grouped queries joined with `Map`s (Phase 3 review)                                                                                                                           | Pass   |
| Upstream fragility              | Timeouts, bounded retries, rate-limit waits; checkpoints only on success (sync tests, mocked)                                                                                 | Pass   |
| Concurrent syncs                | Per-repo lock; the second request gets the running job (sync route tests, mocked)                                                                                             | Pass   |
| Silent staleness/incompleteness | 409 for uncovered history and warnings for trailing gaps (route tests, mocked); seen live in the dashboard in Phase 6                                                         | Pass   |

### Review greps

Over `shared/src`, `server/src`, `server/scripts`, `server/eval` and `web/src`: no `any`, no
non-null assertions, no `dangerouslySetInnerHTML`/`innerHTML`, no lint or type-check
suppressions, no TODOs, and no `temperature`. `console` appears only in the CLI scripts and in
the server's startup-failure path, before the logger exists.

### Results

- `npm run check`: lint, format, typecheck, 272 tests (mocked) and build all pass.
- Headless Chrome against the server on the synced database (live GitHub data): the dashboard
  renders under the CSP with no violations and no app errors; headers as listed above.
- Docker: the image builds on the pinned base and `scripts/docker-smoke.sh` passes (arm64).

### First CI run on GitHub (mocked)

After the push of all phases, [run 47726921945](https://github.com/aaronvinh80-a11y/engineering-pulse/actions/runs/47726921945)
passed: the `check` job (`npm ci`, `npm audit --audit-level=high`, lint, format check,
typecheck, tests, build) in 1 min 13 s, and the `docker` job built the image on amd64 and passed
the smoke test. GitHub warned that `actions/checkout@v4` and `actions/setup-node@v4` target the
deprecated Node 20 runtime; both are now on v7, which runs on Node 24. Their breaking changes
since v4 do not apply here: the npm cache is already set explicitly, and nothing is published.
