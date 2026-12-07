# Engineering notes

Trade-offs, measurements and findings that are worth explaining. Every number here comes from a
run that actually happened; each section says how it was produced.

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
