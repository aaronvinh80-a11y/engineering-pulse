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
