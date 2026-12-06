// Lets "latest sync of a repository" (shown with every analytics response) use an index.
export const sql = `
CREATE INDEX idx_sync_runs_repo_started ON sync_runs(repo_full_name, started_at);
`;
