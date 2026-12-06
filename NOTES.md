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
