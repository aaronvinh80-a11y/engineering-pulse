export type GitHubErrorCode =
  | 'UPSTREAM_NOT_FOUND'
  | 'UPSTREAM_UNAUTHORIZED'
  | 'UPSTREAM_FORBIDDEN'
  | 'UPSTREAM_RATE_LIMITED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_BAD_RESPONSE'
  | 'UPSTREAM_ERROR'
  | 'ABORTED';

/**
 * A failed GitHub call. Messages are written by us and never contain the token, headers
 * or response bodies, so they are safe to store and return to clients.
 */
export class GitHubError extends Error {
  override readonly name = 'GitHubError';

  constructor(
    readonly code: GitHubErrorCode,
    message: string,
    readonly details: { readonly status?: number; readonly retryAt?: Date } = {},
  ) {
    super(message);
  }
}
