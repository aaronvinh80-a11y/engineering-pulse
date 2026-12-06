import { z } from 'zod';

const optionalSecret = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_PATH: z.string().trim().min(1).default('data/engineering-pulse.db'),
  GITHUB_TOKEN: z.string().trim().min(1, 'is required'),
  GITHUB_REPO_ALLOWLIST: z
    .string()
    .trim()
    .optional()
    .transform((value) =>
      value === undefined || value === ''
        ? undefined
        : value
            .split(',')
            .map((name) => name.trim().toLowerCase())
            .filter((name) => name !== ''),
    )
    .refine(
      (names) =>
        names === undefined || names.every((name) => /^[a-z0-9-]+\/[a-z0-9._-]+$/.test(name)),
      'must be a comma-separated list of owner/repo names',
    ),
  ANTHROPIC_API_KEY: optionalSecret,
  API_KEY: optionalSecret,
});

export interface Config {
  readonly nodeEnv: 'development' | 'production' | 'test';
  readonly host: string;
  readonly port: number;
  readonly logLevel: string;
  readonly databasePath: string;
  readonly githubToken: string;
  readonly githubRepoAllowlist: readonly string[] | undefined;
  readonly anthropicApiKey: string | undefined;
  readonly apiKey: string | undefined;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/**
 * Parses and validates environment variables.
 * Error messages name the variable and the rule it broke, never the value it held.
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new ConfigError(`Invalid environment configuration:\n${problems.join('\n')}`);
  }
  const parsed = result.data;
  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    databasePath: parsed.DATABASE_PATH,
    githubToken: parsed.GITHUB_TOKEN,
    githubRepoAllowlist: parsed.GITHUB_REPO_ALLOWLIST,
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
    apiKey: parsed.API_KEY,
  };
}
