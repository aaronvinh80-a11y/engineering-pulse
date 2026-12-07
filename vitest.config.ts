import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Resolve workspace packages to their TypeScript sources (see shared/package.json exports).
    conditions: ['development'],
  },
  ssr: {
    resolve: { conditions: ['development'] },
  },
  test: {
    include: ['server/test/**/*.test.ts', 'web/src/**/*.test.ts'],
    environment: 'node',
  },
});
