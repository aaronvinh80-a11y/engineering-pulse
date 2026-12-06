import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import { TEST_SECRETS } from './helpers.js';

const validEnv = {
  GITHUB_TOKEN: TEST_SECRETS.githubToken,
  ANTHROPIC_API_KEY: TEST_SECRETS.anthropicApiKey,
  API_KEY: TEST_SECRETS.apiKey,
};

function errorMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).message;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('parses a valid environment and applies defaults', () => {
    expect(loadConfig(validEnv)).toEqual({
      nodeEnv: 'development',
      host: '127.0.0.1',
      port: 3000,
      logLevel: 'info',
      databasePath: 'data/engineering-pulse.db',
      githubToken: TEST_SECRETS.githubToken,
      githubRepoAllowlist: undefined,
      anthropicApiKey: TEST_SECRETS.anthropicApiKey,
      anthropicModel: 'claude-sonnet-5-5',
      anthropicEffort: 'medium',
      apiKey: TEST_SECRETS.apiKey,
    });
  });

  it('coerces PORT and accepts explicit values', () => {
    const config = loadConfig({
      ...validEnv,
      PORT: '8080',
      HOST: '0.0.0.0',
      NODE_ENV: 'production',
    });
    expect(config.port).toBe(8080);
    expect(config.host).toBe('0.0.0.0');
    expect(config.nodeEnv).toBe('production');
  });

  it('allows ANTHROPIC_API_KEY and API_KEY to be missing or empty', () => {
    const config = loadConfig({ GITHUB_TOKEN: TEST_SECRETS.githubToken, ANTHROPIC_API_KEY: '' });
    expect(config.anthropicApiKey).toBeUndefined();
    expect(config.apiKey).toBeUndefined();
  });

  it('accepts a model and effort, and rejects an unknown effort', () => {
    const config = loadConfig({
      ...validEnv,
      ANTHROPIC_MODEL: 'claude-opus-5-5',
      ANTHROPIC_EFFORT: 'high',
    });
    expect(config).toMatchObject({ anthropicModel: 'claude-opus-5-5', anthropicEffort: 'high' });
    expect(errorMessage(() => loadConfig({ ...validEnv, ANTHROPIC_EFFORT: 'extreme' }))).toContain(
      'ANTHROPIC_EFFORT',
    );
  });

  it('fails when GITHUB_TOKEN is missing, naming the variable', () => {
    const message = errorMessage(() =>
      loadConfig({ ANTHROPIC_API_KEY: TEST_SECRETS.anthropicApiKey }),
    );
    expect(message).toContain('GITHUB_TOKEN');
  });

  it('fails when GITHUB_TOKEN is blank', () => {
    expect(errorMessage(() => loadConfig({ GITHUB_TOKEN: '   ' }))).toContain('GITHUB_TOKEN');
  });

  it('never includes secret or invalid values in the error message', () => {
    const message = errorMessage(() =>
      loadConfig({
        ...validEnv,
        PORT: 'not-a-port-SECRETISH',
        LOG_LEVEL: 'loud-SECRETISH',
      }),
    );
    expect(message).toContain('PORT');
    expect(message).toContain('LOG_LEVEL');
    expect(message).not.toContain('SECRETISH');
    for (const secret of Object.values(TEST_SECRETS)) {
      expect(message).not.toContain(secret);
    }
  });

  it('rejects an out-of-range PORT', () => {
    expect(errorMessage(() => loadConfig({ ...validEnv, PORT: '70000' }))).toContain('PORT');
  });
});
