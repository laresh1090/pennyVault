import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Unit tests must not need a database, Redis or network.
    env: { NODE_ENV: 'test' },
    coverage: {
      provider: 'v8',
      include: ['src/lib/money.ts', 'src/lib/dates.ts', 'src/services/quote.ts', 'src/services/plan-state.ts'],
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
      reporter: ['text', 'html'],
    },
  },
});
