import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { testTimeout: 60000, hookTimeout: 30000, pool: 'forks', maxWorkers: 4, minWorkers: 1 },
});
