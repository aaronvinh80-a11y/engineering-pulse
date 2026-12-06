import { STATUS_CODES } from 'node:http';
import type { ProblemDetails, ValidationIssue } from '@engineering-pulse/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

interface ProblemInput {
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
  readonly errors?: readonly ValidationIssue[];
}

export function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  input: ProblemInput,
): FastifyReply {
  const body: ProblemDetails = {
    type: 'about:blank',
    title: STATUS_CODES[input.status] ?? 'Error',
    status: input.status,
    code: input.code,
    requestId: request.id,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
    ...(input.errors === undefined ? {} : { errors: [...input.errors] }),
  };
  return reply.status(input.status).type(PROBLEM_CONTENT_TYPE).send(body);
}
