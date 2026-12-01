import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.local-backups/**',
      '**/coverage/**',
      '**/.git/**',
      'tests/integration/**',
    ],
  },
});
