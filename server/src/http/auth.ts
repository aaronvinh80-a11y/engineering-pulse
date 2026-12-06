import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpProblem } from './problem.js';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * Returns a preHandler that requires `Authorization: Bearer <apiKey>` when an API key is
 * configured. Without one, the route is open (documented as local-use only).
 * Comparison is constant-time on fixed-length digests.
 */
export function requireApiKey(apiKey: string | undefined) {
  const expected = apiKey === undefined ? undefined : digest(apiKey);
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (expected === undefined) return;
    const header = request.headers.authorization ?? '';
    const match = /^Bearer (.+)$/.exec(header);
    if (match?.[1] !== undefined && timingSafeEqual(digest(match[1]), expected)) return;
    void reply.header('www-authenticate', 'Bearer');
    throw new HttpProblem(401, 'UNAUTHORIZED', 'A valid API key is required for this operation');
  };
}
