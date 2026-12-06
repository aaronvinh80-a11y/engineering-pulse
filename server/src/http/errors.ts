import type { ValidationIssue } from '@engineering-pulse/shared';
import type { FastifyError, FastifyInstance } from 'fastify';
import { HttpProblem, sendProblem } from './problem.js';
import { RequestValidationError } from './zod.js';

const CODE_BY_STATUS: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  406: 'NOT_ACCEPTABLE',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

const VALIDATION_LOCATIONS: readonly ValidationIssue['location'][] = [
  'params',
  'querystring',
  'body',
  'headers',
];

function toValidationIssues(error: RequestValidationError): ValidationIssue[] {
  const location =
    VALIDATION_LOCATIONS.find((candidate) => candidate === error.validationContext) ?? 'body';
  return error.issues.map((issue) => ({
    location,
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

type HandledError = FastifyError | RequestValidationError | HttpProblem;

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error: HandledError, request, reply) => {
    if (error instanceof HttpProblem) {
      return sendProblem(request, reply, {
        status: error.status,
        code: error.code,
        ...(error.detail === undefined ? {} : { detail: error.detail }),
      });
    }
    if (error instanceof RequestValidationError) {
      return sendProblem(request, reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        detail: 'The request is invalid.',
        errors: toValidationIssues(error),
      });
    }

    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      // Fastify's own 4xx messages (malformed JSON, unsupported media type, ...) are safe to show.
      return sendProblem(request, reply, {
        status,
        code: CODE_BY_STATUS[status] ?? 'CLIENT_ERROR',
        detail: error.message,
      });
    }

    request.log.error({ err: error }, 'unhandled error');
    return sendProblem(request, reply, { status: 500, code: 'INTERNAL_ERROR' });
  });

  app.setNotFoundHandler((request, reply) =>
    sendProblem(request, reply, {
      status: 404,
      code: 'NOT_FOUND',
      detail: `No route for ${request.method} ${request.url.split('?')[0] ?? ''}`,
    }),
  );
}
