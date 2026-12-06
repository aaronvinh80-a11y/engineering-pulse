# CLAUDE.md

Guidance for Claude Code when working in this repository (Engineering Pulse).

## Git workflow rules

These rules are mandatory and override default behavior.

### Repository and identity

- Use the existing Git repository. Never run `git init` or create a nested repository.
- Preserve the repository-local author identity (`user.name` / `user.email` in `.git/config`) and the `origin` remote. Do not change them.
- Never modify global or system Git configuration (`git config --global`, `--system`).

### Commits

- Use Conventional Commits with one of these types: `feat`, `fix`, `chore`, `refactor`, `test`, `docs`, `perf`.
  - Format: `<type>(<optional scope>): <imperative summary>`, e.g. `feat(api): add pulse summary endpoint`.
- Keep commits small, meaningful and logically separated. One concern per commit.
- Before proposing a commit:
  1. Review `git status` and `git diff` (and `git diff --staged`).
  2. Run the relevant tests, lint and type checking, and report the results. Do not commit if they fail unless the user explicitly approves.
  3. Present the proposed commit message and file list to the user.
- **Ask for the user's approval before creating each commit.** Approval for one commit does not carry over to the next.
- Stage files explicitly by path. Avoid `git add -A` / `git add .` unless the diff has been reviewed and contains only intended files.
- Do not add `Co-Authored-By` or other AI attribution trailers to commit messages or PR descriptions.
- Do not fabricate commit timestamps or development history (no `--date`, `GIT_AUTHOR_DATE`, `GIT_COMMITTER_DATE` overrides, no backdated or synthetic commits).

### Never commit

- API keys, tokens, passwords, private keys or any environment secrets (`.env`, `.env.*`, `*.pem`, `*.key`). Only `.env.example` with placeholder values is allowed.
- Local databases (`*.db`, `*.sqlite`, `data/`, etc.).
- Generated build artifacts (`dist/`, `build/`, `coverage/`, `*.tsbuildinfo`, `node_modules/`).
- The original assessment PDF or any other private assessment material (`*.pdf`, `INTERVIEW_PREP.md`).
- Local editor/OS/Claude settings (`.DS_Store`, `.idea/`, `.vscode/`, `.claude/settings.local.json`).

If a file like these appears in `git status`, stop and tell the user rather than committing it. Keep `.gitignore` up to date.

### Safety

- Never push to GitHub (or any remote) without the user's explicit approval for that push.
- Never force-push (`--force`, `--force-with-lease`).
- Never rewrite history: no `rebase`, `commit --amend`, `reset` of published or existing commits, `filter-branch`/`filter-repo`, or squashing existing commits.
- Never run destructive commands: `git reset --hard`, `git clean -fd`, `git checkout -- <path>` / `git restore` over uncommitted work, `git branch -D`, `git stash drop/clear`, deleting tags or remote branches.
- Preserve existing user changes. Inspect the working tree before editing; never discard or overwrite uncommitted work you did not create.

## Project context

Engineering Pulse is a take-home assessment: a GitHub engineering-intelligence service that
syncs PR, review and issue data into SQLite, computes deterministic workflow metrics for a date
range versus the previous equal-length period, and uses Claude to write an evidence-backed
narrative. `PLAN.md` holds the requirements, architecture, API contracts, metric definitions,
sync design, schema, LLM design, test strategy and phased plan.

- The assessment PDF is the source of truth. Never copy it into the repository or commit it.
- Demo repository: `fastify/fastify`.
- Stack: TypeScript (strict), Node.js 22, Fastify, SQLite (better-sqlite3), React + Vite +
  Tailwind + Recharts, Anthropic SDK, Zod, Vitest, Docker Compose, GitHub Actions.

## Engineering standards

### Scope and design
- Mandatory assessment requirements come first, then correctness and verification, then the
  dashboard, then optional polish.
- Prefer simplicity, correctness and maintainability. No microservices, Kubernetes, vector
  databases, LangChain or agent frameworks; no abstractions without a present need.
- A reviewer must be able to start the app with minimal setup (`.env` + `docker compose up`).
- Keep every decision explainable in a live interview; record significant trade-offs in
  `NOTES.md`.
- Follow `PLAN.md`. If a change departs from it, update `PLAN.md` in the same commit and say why.
- No dead code, no unused dependencies.

### TypeScript
- `strict` mode; no `any` (use `unknown` and narrow); no non-null assertions without a comment.
- Validate every boundary with Zod: env, HTTP params/query/body, GitHub responses, LLM output.
  Shared API contracts live in `shared/`.
- Metric logic is pure functions with no I/O.

### Data ingestion and sync
- Analytics read only from SQLite; they never call GitHub in the request path.
- All writes are idempotent upserts keyed by GitHub IDs; a PR's review set is replaced atomically.
- Coverage checkpoints (`history_start`, `complete_through`) move only after every stage of a sync
  has been persisted successfully. Failed or interrupted syncs never advance them.
- Never return incomplete data as complete: uncovered history → 409; trailing gaps → explicit
  `coverage.complete = false` and a warning.
- Store timestamps only through `toIsoTimestamp` (format `YYYY-MM-DDTHH:mm:ss.sssZ`, enforced
  by database checks); never write raw GitHub timestamp strings.
- Never invent missing values: reject records missing required timestamps and count them; exclude
  negative durations and count them.
- Respect GitHub rate limits; use timeouts, bounded retries and conditional requests (ETags).

### Metrics and correctness
- Metrics follow the exact definitions in `PLAN.md` §4 (half-open UTC windows, type-7
  percentiles, `null` for empty samples, `n` with every statistic, feedback groups for merged
  PRs). Changing a definition bumps `FACTS_VERSION` and updates `PLAN.md` and README.
- Document limitations of GitHub's current-state data rather than hiding them.

### LLM engineering
- Default model `claude-sonnet-5-5`, configurable via `ANTHROPIC_MODEL`; effort set explicitly.
  No automatic model fallback. Do not send `temperature` (rejected by this model).
- The LLM never calculates metrics. It receives a fact sheet of server-computed values.
- Structured output with a versioned Zod schema, validated again on the server.
- Prose may not contain digits; numbers and PR references appear only as `{{fact:id}}` /
  `{{pr:n}}` placeholders that the server renders from authoritative values.
- Validate fact IDs, claimed values, claimed directions and required fields; retry once, then
  fail with 502. Never fabricate or substitute AI-looking output on provider failure.
- Keep observations, hypotheses and alternative explanations separate. Never present correlation
  as causation.
- Confidence is a heuristic evidence-strength rating, not a probability; apply the deterministic
  caps in `PLAN.md` §7.7.
- Support `insufficient_data` responses.
- Version the prompt, output schema and fact definitions; cache only validated insights keyed by
  fact snapshot, model, effort, prompt version and schema version.
- Keep untrusted external text (PR titles, bodies, comments, commit messages) out of LLM context
  and out of the database.

### Security
- Secrets only from environment variables. Never log, echo or return tokens or API keys.
- GitHub base URL is fixed; validate owner/repo; reject pagination links to other origins.
- Prepared SQL statements only.
- Render all UI text as text; never `dangerouslySetInnerHTML`.
- Optional `API_KEY` protects sync and insight refresh; document that running without it is for
  local use only.

### Reliability and performance
- No nested lookups over result sets; join with `Map`s or SQL.
- Keep SQLite queries indexed and range-bounded.

### HTTP API
- Base path `/api/v1`; errors are RFC 9457 `application/problem+json` with a stable `code`.
- Status codes: 400 validation, 401 missing/invalid API key, 403 not allowed, 404 unknown
  resource, 409 range not synced, 429 rate limited, 502 invalid/refused LLM output, 503
  dependency not configured/unavailable, 504 timeout.

### Testing, evaluation and verification
- Label every test, eval and report as **mocked**, **live GitHub** or **live model**. CI runs only
  mocked tests; they never call real GitHub or Anthropic APIs.
- Metric tests use independently hand-calculated fixtures with a worked worksheet.
- Cover date boundaries, duplicate reviews, missing timestamps, negative durations and empty
  datasets.
- Keep `npm run verify` (live reconciliation against GitHub Search) and document its caveats.
- Before proposing a commit run lint, typecheck, tests (and build when relevant) and report the
  actual results.
- Never fabricate data, test results, eval scores, benchmarks or verification output. Quote
  numbers only from runs that actually happened.

### Observability
- Structured pino logs with request IDs. Log sync stats and LLM model/tokens/latency/cache hits
  and validation outcomes; never prompt text, model output text or secrets.
