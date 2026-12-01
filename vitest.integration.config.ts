import { defineConfig } from 'vitest/config';

// Needs Docker: starts real PostgreSQL and Kafka with Testcontainers.
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 240_000,
    fileParallelism: false,
  },
});
