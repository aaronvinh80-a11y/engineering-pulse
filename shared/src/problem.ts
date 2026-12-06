import { z } from 'zod';

/** One invalid input field, reported in 400 responses. */
export const ValidationIssueSchema = z.object({
  location: z.enum(['params', 'querystring', 'body', 'headers']),
  path: z.string(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

/** RFC 9457 problem details with a stable machine-readable `code`. */
export const ProblemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  code: z.string(),
  detail: z.string().optional(),
  requestId: z.string(),
  errors: z.array(ValidationIssueSchema).optional(),
});
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;
