# Metrics worksheet (hand-calculated)

Expected values for [`metrics-fixture.ts`](metrics-fixture.ts), worked out by hand from the
definitions in `PLAN.md` §4, independently of the implementation. `metrics.test.ts` asserts that
the implementation reproduces every number below.

## Periods

- Current **W** = 2026-11-08 … 2026-11-14 → `[11-08T00:00Z, 11-15T00:00Z)`, 7 days.
- Previous **P** = 2026-11-01 … 2026-11-07 → `[11-01T00:00Z, 11-08T00:00Z)`.
- All times are 2026, UTC. Durations in hours.

Type-7 quantile: sorted `x[0..n−1]`, `h = (n−1)q`, `Q = x[⌊h⌋] + (h−⌊h⌋)(x[⌈h⌉]−x[⌊h⌋])`.

## Data

Users: alice, bob, carol, dave, erin (human); `renovate[bot]` (bot).

| PR  | author        | created                 | merged / closed              | size    | reviews (reviewer state time)                                                                              | comments                                                    |
| --- | ------------- | ----------------------- | ---------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1   | alice         | 11-08 00:00 (= W.start) | merged 11-09 12:00           | 40      | R1 bob APPROVED 11-08 06:00                                                                                | —                                                           |
| 2   | bob           | 11-03 10:00             | merged 11-10 10:00           | 600     | R2 carol CHANGES_REQUESTED 11-05 10:00; R3 carol APPROVED 11-09 10:00; R4 bob (self) COMMENTED 11-04 00:00 | —                                                           |
| 3   | carol         | 11-10 00:00             | merged 11-10 04:00           | 10      | —                                                                                                          | dave 11-10 01:00 (synced)                                   |
| 4   | dave          | 11-11 00:00             | merged 11-11 02:00           | 3       | —                                                                                                          | dave (self) 11-11 01:00; renovate[bot] 11-11 01:30 (synced) |
| 5   | alice         | 11-12 00:00             | merged 11-15 00:00 (= W.end) | 20      | R5 erin APPROVED 11-14 00:00                                                                               | —                                                           |
| 6   | erin          | 11-13 00:00             | open                         | —       | R11 renovate[bot] COMMENTED 11-13 06:00                                                                    | —                                                           |
| 7   | carol         | 10-20 00:00             | open                         | —       | R6 bob COMMENTED 11-12 00:00                                                                               | —                                                           |
| 8   | renovate[bot] | 11-09 00:00             | merged 11-09 01:00           | 2       | R7 alice APPROVED 11-09 00:30                                                                              | —                                                           |
| 9   | bob           | 11-12 00:00             | closed unmerged 11-13 00:00  | —       | —                                                                                                          | —                                                           |
| 10  | alice         | 11-01 00:00 (= P.start) | merged 11-02 00:00           | 100     | R8 bob APPROVED 11-01 12:00                                                                                | —                                                           |
| 11  | dave          | 11-05 00:00             | merged 11-06 00:00           | 15      | R9 erin APPROVED 11-06 06:00 (after merge)                                                                 | none (synced)                                               |
| 12  | erin          | 11-10 12:00             | merged 11-11 12:00           | unknown | R10 alice APPROVED 11-10 06:00 (before creation)                                                           | —                                                           |

| Issue | author        | created                 | closed      |
| ----- | ------------- | ----------------------- | ----------- |
| I1    | dave          | 11-02 00:00             | 11-09 00:00 |
| I2    | erin          | 11-08 00:00 (= W.start) | 11-08 12:00 |
| I3    | alice         | 11-10 00:00             | open        |
| I4    | renovate[bot] | 11-11 00:00             | 11-12 00:00 |
| I5    | carol         | 10-01 00:00             | open        |
| I6    | bob           | 11-03 00:00             | 11-05 00:00 |
| I7    | dave          | 11-15 00:00 (= W.end)   | open        |

## Default (bots excluded)

Bot records left out of W: PR 8 (created in W), R11 (submitted in W), I4 (created in W) → **3**.

### Pull request flow

**prsOpened.** W: PRs 1 (at W.start, included), 3, 4, 5, 9, 12 and 6 → **7**. P: PRs 10 (at
P.start), 2, 11 → **3**. delta 4, deltaPct 4/3 = **133.3**.

**prsMerged.** W: 1, 2, 3, 4, 12 → **5** (PR 5 merged exactly at W.end: excluded). P: 10, 11 →
**2**. delta 3, deltaPct **150.0**.

**prsClosedUnmerged.** W: PR 9 → **1**. P: **0**. delta 1, deltaPct **null** (previous 0).

**Cycle times.** W: PR1 11-08 00:00→11-09 12:00 = 36; PR2 11-03 10:00→11-10 10:00 = 168;
PR3 4; PR4 2; PR12 24. Sorted `[2, 4, 24, 36, 168]`, n = 5.

- p50: h = 2 → **24**. p75: h = 3 → **36**. p90: h = 3.6 → 36 + 0.6·132 = **115.2**.

P: PR10 24; PR11 24 → `[24, 24]`, n = 2: p50 = p75 = p90 = **24**.
Deltas: p50 **0** (deltaPct **0.0**), p75 **12** (**50.0**), p90 **91.2** (91.2/24 = **380.0**).
lowSample **true** (n = 2 < 5).

**Feedback groups (merged PRs; qualifying review = human, not the author, before the merge).**

- W: PR1 reviewed (bob); PR2 reviewed (carol 11-05, before merge; bob's own review ignored);
  PR3 commented only (dave, not the author, before the merge); PR4 no human feedback (own
  comment and bot comment only); PR12 reviewed (alice, before merge).
  reviewed **3** (0.6), commentedOnly **1** (0.2), noHumanFeedback **1** (0.2), unknown **0**.
- P: PR10 reviewed; PR11 no human feedback (erin's review came after the merge; no comments).
  reviewed **1** (0.5), commentedOnly **0** (0), noHumanFeedback **1** (0.5), unknown **0**.

**cycleTimeByFeedback p50.**

- reviewed: W `[24, 36, 168]` → **36** (n 3); P `[24]` → **24** (n 1); delta **12**, **50.0**.
- commentedOnly: W `[4]` → **4** (n 1); P none → **null** (n 0); delta **null**, **null**.
- noHumanFeedback: W `[2]` → **2** (n 1); P `[24]` → **24** (n 1); delta **−22**,
  −22/24 = **−91.7**.

**timeToFirstReviewHours (reviewed merged PRs).** W: PR1 11-08 00:00→06:00 = 6; PR2
11-03 10:00→11-05 10:00 = 48; PR12 11-10 12:00→11-10 06:00 = −6 → **excluded, counted as a
negative duration**. Values `[6, 48]`, n = 2: p50 h = 0.5 → 6 + 0.5·42 = **27**; p90 h = 0.9 →
6 + 0.9·42 = **43.8**. P: PR10 12 → p50 = p90 = **12** (n 1).
Deltas: p50 **15** (**125.0**), p90 **31.8** (31.8/12 = **265.0**).

**reviewToMergeHours.** W: PR1 11-08 06:00→11-09 12:00 = 30; PR2 11-05 10:00→11-10 10:00 =
120; PR12 11-10 06:00→11-11 12:00 = 30. `[30, 30, 120]`: p50 h = 1 → **30**; p90 h = 1.8 →
30 + 0.8·90 = **102**. P: PR10 11-01 12:00→11-02 00:00 = **12**.
Deltas: p50 **18** (**150.0**), p90 **90** (**750.0**).
Check: 6 + 30 = 36 (PR1), 48 + 120 = 168 (PR2), −6 + 30 = 24 (PR12).

**changesRequestedRate.** W: 1 of 3 reviewed merged PRs (PR2) → **0.333** (n 3). P: 0 of 1 →
**0** (n 1). delta **0.333**, deltaPct **null** (previous 0). lowSample **true**.

**prSizeLines p50 (merged, size known).** W: `[3, 10, 40, 600]` (PR12 unknown → sizeUnknown
**1**): h = 1.5 → 10 + 0.5·30 = **25** (n 4). P: `[15, 100]` → **57.5** (n 2).
delta **−32.5**, −32.5/57.5 = **−56.5**.

**cycleTimeBySize p50** (XS ≤ 10, S ≤ 100, M ≤ 500, L ≤ 1000, XL > 1000).

- XS: W PR3 (10 lines, boundary) 4, PR4 2 → `[2, 4]` → **3** (n 2); P none → **null** (n 0).
- S: W PR1 36 → **36** (n 1); P PR10 (100 lines, boundary) 24, PR11 24 → **24** (n 2); delta
  **12**, **50.0**.
- M: none in either → **null** (n 0).
- L: W PR2 168 → **168** (n 1); P **null** (n 0).
- XL: **null** (n 0) in both.

**openPrBacklog at the window end** (created < end and not closed before end).

- W.end = 11-15: PR5 (closed exactly at 11-15 → still open at end), PR6, PR7 → **3**.
  Older than 7 days (created before 11-08): PR7 → **1**.
- P.end = 11-08: PR2 (closed 11-10), PR7 → **2**. Older than 7 days (created before 11-01):
  PR7 → **1**.
- Deltas: backlog **1** (**50.0**); older **0** (**0.0**).

**awaitingFirstReview** (open at end, no qualifying review before end).

- W: PR5 reviewed (erin 11-14); PR6 has only a bot review → **awaiting**, age 11-13→11-15 =
  **48**; PR7 reviewed (bob 11-12). Count **1**.
- P: PR2 reviewed (carol 11-05); PR7's review comes on 11-12, after P.end → **awaiting**, age
  10-20→11-08 = 19 days = **456**. Count **1**.
- Deltas: count **0** (**0.0**); age p50 **−408** (−408/456 = **−89.5**).

### Reviews (qualifying reviews submitted in the window, any PR state, self-reviews excluded)

- W: R1 bob, R3 carol, R5 erin, R6 bob, R7 alice (on the bot's PR: the reviewer is human),
  R10 alice → **6**. R11 is a bot review: excluded. PRs reviewed: 1, 2, 5, 7, 8, 12 → **6**.
  Reviewers: alice 2, bob 2, carol 1, erin 1 → **4** active. Top reviewer (tie broken by login):
  alice 2/6 = **0.333**; top two 4/6 = **0.667**.
- P: R2 carol, R8 bob, R9 erin (after the merge, still a review) → **3**; R4 is bob's own →
  excluded. PRs reviewed: 2, 10, 11 → **3**. Active **3**. Top 1/3 = **0.333**, top two
  2/3 = **0.667**.
- Deltas: reviewsSubmitted **3** (**100.0**); prsReviewed **3** (**100.0**); activeReviewers
  **1** (**33.3**); shares **0** (**0.0**), lowSample **true** (P n = 3).

### Issues

- Opened: W I2 (at W.start), I3 → **2** (I4 is a bot's; I7 at W.end is outside). P: I1, I6 →
  **2**. delta **0**, **0.0**.
- Closed: W I1, I2 → **2**. P I6 → **1**. delta **1**, **100.0**.
- Net flow: W 2 − 2 = **0**; P 2 − 1 = **1**; delta **−1**, **−100.0**.
- Time to close p50: W I1 168, I2 12 → `[12, 168]` → **90** (n 2); P I6 48 → **48** (n 1);
  delta **42**, 42/48 = **87.5**.
- Backlog at end: W I3, I5 → **2** (I7 created at W.end is not open before it); P (11-08) I1
  (closed 11-09), I5 → **2** (I6 closed 11-05). delta **0**, **0.0**.

### Anomalies

- W: negative durations `{ timeToFirstReviewHours: 1 }`, sizeUnknown **1**.
- P: none, sizeUnknown **0**.

## With `includeBots=true` (W only)

- prsOpened **8** and prsMerged **6** (PR 8 added).
- Feedback: PR8 reviewed by alice (00:30, before the 01:00 merge) → reviewed **4**.
- reviewsSubmitted **7** (R11 added; PR6's author is erin, so it is not a self-review).
- awaitingFirstReview stays **1**: bot reviews never count as a first review.
- issuesOpened **3**, issuesClosed **3** (I4 added).
- excludedBotRecords **0**.

## Leaderboards (W, bots excluded)

- Top authors by merged PRs: alice, bob, carol, dave, erin, 1 each (ties by login). With
  limit 2: alice, bob.
- Top reviewers: alice (reviews 2, approvals 2, changes requested 0, PRs 2), bob (2, 1, 0, 2),
  carol (1, 1, 0, 1), erin (1, 1, 0, 1).

## Trends for 2026-11-01 … 2026-11-10 (10 days, bots excluded)

| bucket        | days | partial | opened             | merged            | cycle p50 (n)           | first review p50 (n) | reviews             |
| ------------- | ---- | ------- | ------------------ | ----------------- | ----------------------- | -------------------- | ------------------- |
| 11-01 … 11-07 | 7    | no      | 3                  | 2                 | 24 (2)                  | 12 (1)               | 3                   |
| 11-08 … 11-10 | 3    | yes     | 3 (PR1, PR3, PR12) | 3 (PR1, PR2, PR3) | `[4, 36, 168]` → 36 (3) | `[6, 48]` → 27 (2)   | 4 (R1, R7, R3, R10) |
