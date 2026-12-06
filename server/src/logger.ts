import type { LoggerOptions } from 'pino';

/**
 * Paths removed from every log line. Fastify's default request serializer does not log
 * headers, so these are defence in depth against a future `log.info({ req.headers })` or a
 * config object being logged by mistake.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'headers.authorization',
  'headers.cookie',
  'headers["x-api-key"]',
  'githubToken',
  'anthropicApiKey',
  'apiKey',
  '*.githubToken',
  '*.anthropicApiKey',
  '*.apiKey',
];

export function loggerOptions(level: string): LoggerOptions {
  return {
    level,
    redact: { paths: REDACTED_PATHS, censor: '[Redacted]' },
  };
}
