import { Writable } from 'node:stream';
import type { Config } from '../src/config.js';

export const TEST_SECRETS = {
  githubToken: 'fake-github-token-for-tests',
  anthropicApiKey: 'fake-anthropic-key-for-tests',
  apiKey: 'fake-service-api-key-for-tests',
} as const;

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    logLevel: 'info',
    databasePath: ':memory:',
    githubToken: TEST_SECRETS.githubToken,
    githubRepoAllowlist: undefined,
    anthropicApiKey: TEST_SECRETS.anthropicApiKey,
    anthropicModel: 'claude-sonnet-5-5',
    anthropicEffort: 'medium',
    apiKey: TEST_SECRETS.apiKey,
    ...overrides,
  };
}

/** A writable stream that keeps every log line so tests can inspect it. */
export function captureStream(): { stream: Writable; lines: () => string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { stream, lines: () => chunks.join('').split('\n').filter(Boolean) };
}
