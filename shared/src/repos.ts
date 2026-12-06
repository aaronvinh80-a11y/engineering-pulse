import { z } from 'zod';

/** GitHub's rules for user/org names. */
export const OwnerSchema = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'must be a valid GitHub owner name');

/** GitHub's rules for repository names; `.` and `..` would change the request path. */
export const RepoNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/, 'must be a valid GitHub repository name')
  .refine((name) => name !== '.' && name !== '..', 'must be a valid GitHub repository name');

export const RepoParamsSchema = z.object({ owner: OwnerSchema, repo: RepoNameSchema });
export type RepoParams = z.infer<typeof RepoParamsSchema>;
